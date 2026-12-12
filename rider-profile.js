// Shared rider selection and device saves for both game modes.
function createRiderProfiles({career, key, normalize, apply, canRefresh, endpoint, game}) {
  const byId = id => document.getElementById(id);
  const dialog = byId('login'), form = byId('riderForm'), nameField = byId('loginName');
  const pinField = byId('loginPin'), message = byId('loginMsg'), submit = byId('loginBtn');
  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
  const own = (table, name) => Object.prototype.hasOwnProperty.call(table, name);
  const object = v => v != null && typeof v === 'object' && !Array.isArray(v);
  const token = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
  let mode, request = 0, epoch = 0, serial = 0, timer, paintTimer, flight, suspended = false;
  let shadow, guestId, memoryOnly = false, retryDelay = 2000;
  let store = {list:{}, pins:{}, sync:{}, last:''};

  function readStore() {
    if (memoryOnly) return store;
    try {
      const data = JSON.parse(localStorage.getItem(key));
      if (data?.list) store = {...data, pins:data.pins || {}, sync:data.sync || {}};
    } catch {}
    return store;
  }
  function writeStore() {
    try {
      localStorage.setItem(key, JSON.stringify(store));
      memoryOnly = false;
      return true;
    } catch {
      memoryOnly = true;
      notice('기기 저장 공간을 사용할 수 없어요. 창을 닫으면 이번 기록이 사라질 수 있어요.');
      return false;
    }
  }
  function cached(name) {
    return own(store.list, name) ? store.list[name] : null;
  }
  function normalized(profile, name) { return normalize(clone(profile), name); }
  function equal(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => own(b,k) && equal(a[k],b[k]));
  }
  function progress(profile) {
    const {savedAt, syncId, linkId, ...fields} = normalized(profile, profile.name);
    return fields;
  }
  function same(a,b) { return a && b ? equal(progress(a), progress(b)) : a === b; }

  // Only replay edits made since the local baseline. The server may legitimately
  // contain a lower balance after a purchase or a faster (smaller) lap time.
  class SyncConflict extends Error {}
  function rebase(base, local, remote) {
    if (!remote) return clone(local);
    const from = normalized(base, local.name), to = normalized(local, local.name);
    const result = normalized(remote, local.name);
    function changed(before, after, current, path) {
      if (equal(before, after)) return clone(current);
      const number = v => Number.isFinite(v) ? v : 0;
      if (path === 'money' || path === 'races' || path === 'story.runs' || path === 'story.done') {
        const value = number(current) + after - number(before);
        if (value < 0) throw new SyncConflict('잔액 또는 횟수');
        return value;
      }
      if (path === 'wins' || /^ladder\.[^.]+\.wins$/.test(path)) {
        return Array.from({length:Math.max(current?.length || 0, after.length)}, (_, i) =>
          number(current?.[i]) + number(after[i]) - number(before?.[i]));
      }
      if (path === 'story.best' || path.startsWith('best.a:')) return Math.max(number(current), after);
      if (path.startsWith('best.')) return current > 0 && after > 0 ? Math.min(current, after) : current || after;
      if (path.startsWith('cos.owned.') && Array.isArray(after)) {
        const bought = after.filter(id => !before?.includes(id));
        if (bought.some(id => current?.includes(id))) throw new SyncConflict('중복 구매');
        return [...new Set([...(current || []), ...bought])];
      }
      if (path.startsWith('parts.') && number(current) !== number(before)) throw new SyncConflict('부품 강화');
      if (object(after)) {
        const out = object(current) ? clone(current) : {};
        for (const k of Object.keys(after)) {
          if (own(Object.prototype,k) || (!path && ['name','savedAt','linkId','syncId'].includes(k))) continue;
          if (!equal(before?.[k], after[k])) out[k] = changed(before?.[k], after[k], current?.[k], path ? path+'.'+k : k);
        }
        return out;
      }
      return clone(after); // selected course, tier, outfit or equipped parts
    }
    return changed(from, to, result, '');
  }

  function notice(text, riderName) {
    const el = byId('riderStatus');
    RiderLocale.text(el,text);
    if (riderName) {
      const nameEl = document.createElement('bdi');
      nameEl.translate = false;
      nameEl.textContent = riderName;
      el.prepend(nameEl, ' · ');
    }
    el.hidden = false;
    clearTimeout(el.hideTimer);
    el.hideTimer = setTimeout(() => { el.hidden = true; }, 5500);
  }
  function lookup(name, pin) {
    if (!endpoint || navigator.onLine === false) return Promise.resolve(null);
    return new Promise(resolve => {
      const callback = 'jrProfile' + Date.now().toString(36) + '_' + (++serial);
      const script = document.createElement('script');
      function finish(value) {
        clearTimeout(timeout);
        delete window[callback];
        script.remove();
        if (object(value?.profile) && !value.profile.name) value.profile.name = name;
        resolve(value);
      }
      const timeout = setTimeout(() => finish(null), 8000);
      window[callback] = finish;
      script.onerror = () => finish(null);
      const url = new URL(endpoint);
      url.search = new URLSearchParams({game, kind:'load', name, pin, callback, t:Date.now()});
      script.src = url;
      document.head.append(script);
    });
  }
  async function upload(profile, pin) {
    const body = JSON.stringify({game, kind:'save', name:profile.name, pin, profile});
    try {
      await fetch(endpoint, {signal:globalThis.AbortSignal?.timeout?.(10000), method:'POST',
        headers:{'Content-Type':'text/plain;charset=utf-8'}, body, keepalive:true});
    } catch {} // A failed or opaque POST can still have reached Apps Script. Read it back.
  }
  function locked(name, task) {
    return navigator.locks ? navigator.locks.request(key+':'+name, task) : task();
  }
  function record(name) {
    return store.sync[name] ||= {base:clone(cached(name)), legacy:true};
  }
  function valid(reply, name) {
    return reply?.ok === true && object(reply.profile) && reply.profile.name === name && Number.isFinite(reply.profile.money);
  }
  function missing(reply) { return reply?.reason === 'none' && !reply.ok; }

  function paint() {
    clearTimeout(paintTimer);
    if (suspended || career.guest) return;
    if (!canRefresh()) { paintTimer = setTimeout(paint, 750); return; }
    readStore();
    const p = cached(career.profile.name);
    if (!p) return;
    career.profile = normalized(p,p.name);
    apply();
    shadow = clone(career.profile); // race.apply also materializes track defaults
  }
  function activate(profile, name, pin, guest) {
    ++epoch; flight = null; retryDelay = 2000;
    clearTimeout(timer); clearTimeout(paintTimer);
    Object.assign(career, {profile:normalized(profile,name), pin, guest, online:false});
    store.last = guest ? '' : name;
    if (guest) {
      store.guest = clone(career.profile);
      guestId = store.guestId ||= token();
    } else {
      store.list[name] = clone(career.profile);
      store.pins[name] = pin;
      record(name);
    }
    writeStore();
    document.body.classList.toggle('device-rider', guest);
    RiderLocale.text(byId('switchBtn'), guest ? '라이더 불러오기' : '라이더 전환');
    apply();
    shadow = clone(career.profile);
  }
  function useGuest() { activate(readStore().guest, '게스트', '', true); }
  function eligible() {
    return !suspended && endpoint && navigator.onLine !== false && !career.guest && /^\d{4}$/.test(career.pin);
  }
  function schedule(delay = 0) {
    clearTimeout(timer);
    if (eligible()) timer = setTimeout(sync, delay);
  }
  function save() {
    if (!career.profile || suspended) return;
    readStore();
    const p = career.profile, name = p.name;
    // A restored tab can still be showing a guest who has since linked to a rider.
    const linked = career.guest && guestId !== store.guestId && store.guestTransfers?.[guestId];
    const guest = career.guest && !linked;
    const owner = linked || name;
    const disk = guest ? store.guest : cached(owner);
    let merged;
    try {
      merged = rebase(shadow, p, disk);
    } catch (err) {
      if (!(err instanceof SyncConflict)) throw err;
      (store.conflicts ||= []).push({name:owner, base:clone(shadow), local:clone(p), at:Date.now()});
      writeStore();
      notice('다른 화면의 변경과 겹쳐 이번 기록을 기기에 별도로 보관했어요.');
      shadow = clone(p);
      return;
    }
    merged.name = owner;
    merged.savedAt = p.savedAt = Date.now();
    if (guest) store.guest = merged;
    else { record(owner); store.list[owner] = merged; }
    writeStore();
    shadow = clone(p);
    if (!guest && !linked) schedule(350);
  }

  function recognized(remote, sent, idField = 'syncId') {
    if (!remote) return false;
    const receipt = sent[idField] && remote[idField] === sent[idField];
    // Older servers may strip the receipt or add fields. Require all posted
    // progress when the receipt is absent. A partial echo cannot retire the journal.
    function covers(actual, expected) {
      if (object(expected)) {
        return object(actual) && Object.keys(expected).every(k => covers(actual[k],expected[k]));
      }
      return receipt ? actual !== undefined : equal(actual,expected);
    }
    const {savedAt, syncId, linkId, ...expected} = sent;
    return covers(remote,expected) || same(remote,sent);
  }
  // Called with the account lock, after a fresh read. No POST is allowed before this step.
  function reconcile(name, remote, prepareUpload = true) {
    readStore();
    const state = record(name), local = cached(name);
    if (state.attempt) {
      const {sent, before} = state.attempt;
      if (recognized(remote,sent)) {
        store.list[name] = rebase(sent,local,remote);
        state.base = clone(remote);
        delete state.attempt;
      } else if (same(remote,before)) {
        // Lost acknowledgement or a rejected write. Retry exactly the same image.
        if (memoryOnly && !writeStore()) throw new Error('storage');
        return sent;
      } else throw new SyncConflict('전송 확인');
    } else {
      if (state.legacy && remote && state.base && !same(remote,state.base)) {
        // A pre-upgrade cache has no common ancestor. Keep its original bytes for recovery.
        state.legacyBackup ||= clone(state.base);
        if (!remote.savedAt || (state.base.savedAt || 0) >= remote.savedAt) {
          notice('서버 기록을 불러왔어요. 이전 기기 기록도 별도로 보관했어요.');
        }
      }
      store.list[name] = rebase(state.base,local,remote);
      state.base = clone(remote);
      delete state.legacy;
    }
    const next = store.list[name];
    if (same(next,remote)) { writeStore(); return null; }
    if (!prepareUpload) { writeStore(); return next; }
    next.savedAt = Math.max(Date.now(), (Number(remote?.savedAt) || 0) + 1);
    next.syncId = token();
    state.attempt = {before:clone(remote), sent:clone(next)};
    if (!writeStore()) throw new Error('storage'); // journal must survive navigation before POST
    return state.attempt.sent;
  }

  async function sync() {
    if (flight || !eligible()) return;
    const turn = epoch, name = career.profile.name, pin = career.pin;
    const active = () => turn === epoch && !suspended;
    const marker = {}; flight = marker;
    let nextDelay = null;
    try {
      await locked(name, async () => {
        if (!active()) return;
        const reply = await lookup(name,pin);
        if (!active()) return;
        if (!valid(reply,name) && !missing(reply)) {
          career.online = false;
          if (!reply || !reply.reason) nextDelay = retryDelay;
          return;
        }
        const sent = reconcile(name, valid(reply,name) ? reply.profile : null);
        career.online = true;
        paint();
        if (!sent || !active()) { retryDelay = 2000; return; }
        readStore();
        const attempt = record(name).attempt;
        if (attempt?.sent.syncId !== sent.syncId) { nextDelay = 0; return; }
        // Navigation can release a Web Lock while a keepalive POST is still in transit.
        // Give that write a read-back window before retrying the same absolute snapshot.
        const now = Date.now();
        const age = now - (attempt.postedAt || 0);
        if (attempt.postedAt && age >= 0 && age < 15000) { nextDelay = 15000 - age; return; }
        attempt.postedAt = now;
        if (!writeStore()) throw new Error('storage');
        await upload(sent,pin);
        if (!active()) return;
        const check = await lookup(name,pin);
        if (!active()) return;
        if (!valid(check,name) || !recognized(check.profile,sent)) {
          career.online = false; nextDelay = retryDelay; return;
        }
        // Re-read the journal: the player may have earned more during the POST.
        nextDelay = reconcile(name,check.profile,false) ? 0 : null;
        retryDelay = 2000;
        paint();
      });
    } catch (err) {
      if (active()) {
        career.online = false;
        if (err instanceof SyncConflict) notice('두 기록의 변경이 겹쳐 서버 전송을 보류했어요. 기기 기록은 보관했어요.');
        else nextDelay = retryDelay;
      }
    } finally {
      if (flight === marker) flight = null;
      if (active() && nextDelay !== null) {
        if (nextDelay > 0) retryDelay = Math.min(60000, retryDelay * 2);
        schedule(nextDelay);
      }
    }
  }
  function restore() {
    readStore();
    const name = store.last;
    if (!name || !cached(name)) { useGuest(); return; }
    activate(cached(name),name,store.pins[name] || '',false);
    return sync();
  }

  function setMode(next) {
    ++request;
    mode = next;
    const linking = mode === 'link';
    RiderLocale.text(byId('riderTitle'), linking ? '라이더 저장' : '라이더 불러오기');
    RiderLocale.text(byId('riderHint'), linking
      ? '새 이름과 숫자 4자리를 정하면 지금까지의 기록과 장비를 다른 기기에서도 이어갈 수 있어요.'
      : '저장할 때 정한 라이더 이름과 숫자 4자리를 입력하세요.');
    RiderLocale.text(submit, linking ? '이 기록 저장하기' : '불러오기');
    byId('changeRiderMode').hidden = !career.guest;
    RiderLocale.text(byId('changeRiderMode'), linking ? '기존 라이더 불러오기' : '현재 기록을 새 이름으로 저장');
    byId('deviceRider').hidden = linking || career.guest || !readStore().guest;
    byId('recentNames').replaceChildren();
    if (!linking) {
      for (const name of Object.keys(store.list).reverse().slice(0, 8)) {
        const chip = document.createElement('button');
        chip.type = 'button'; chip.className = 'chip'; chip.translate = false; chip.textContent = name;
        chip.onclick = () => {
          nameField.value = name;
          pinField.value = store.pins[name] || '';
          pinField.focus();
        };
        byId('recentNames').append(chip);
      }
    }
    nameField.value = ''; pinField.value = '';
    pinField.autocomplete = linking ? 'new-password' : 'current-password';
    message.textContent = '';
    submit.disabled = false;
  }
  function open(next) {
    setMode(next);
    dialog.classList.remove('hide');
    dialog.showModal();
  }
  function close() {
    ++request;
    dialog.close();
    dialog.classList.add('hide');
  }
  async function submitRider(event) {
    event.preventDefault();
    if (submit.disabled) return;
    const name = nameField.value.trim(), pin = pinField.value;
    if (!name || own(Object.prototype, name)) { RiderLocale.text(message, '다른 라이더 이름을 입력하세요.'); nameField.focus(); return; }
    if (!/^\d{4}$/.test(pin)) { RiderLocale.text(message, '비밀번호는 숫자 4자리예요.'); pinField.focus(); return; }
    const ticket = ++request, linking = mode === 'link';
    const current = () => ticket === request && !suspended;
    submit.disabled = true;
    RiderLocale.text(message, '라이더를 확인하고 있어요…');
    try {
      await locked(name, async () => {
        if (!current()) return;
        let reply = await lookup(name,pin);
        if (!current()) return;
        readStore();
        if (!linking) {
          const exists = valid(reply,name);
          const onDevice = cached(name) && store.pins[name] === pin;
          if (!exists && !(onDevice && (!reply || missing(reply)))) {
            RiderLocale.text(message, !reply ? '서버에 연결하지 못했어요. 잠시 후 다시 시도하세요.'
              : missing(reply) ? '저장된 라이더 이름을 찾을 수 없어요.' : '이름과 비밀번호를 다시 확인하세요.');
            return;
          }
          activate(onDevice ? cached(name) : reply.profile,name,pin,false);
          if (exists || missing(reply)) {
            try {
              const pending = reconcile(name, exists ? reply.profile : null,false);
              career.online = true;
              paint();
              if (pending) schedule();
            } catch (err) {
              if (!(err instanceof SyncConflict)) throw err;
              close();
              notice('라이더를 불러왔어요. 두 기록의 변경이 겹쳐 서버 전송을 보류했어요.');
              return;
            }
          } else schedule(retryDelay);
        } else {
          if (!career.guest || store.guestId !== guestId) {
            RiderLocale.text(message, '다른 화면에서 이미 라이더를 전환했어요.'); return;
          }
          if (!reply) { RiderLocale.text(message, '서버에 연결하지 못했어요. 기록은 이 기기에 있어요.'); return; }
          const guest = store.guest;
          let attempt = store.pendingLink;
          if (!attempt || attempt.name !== name || attempt.id !== guest.linkId) attempt = null;
          function matches(remote) {
            return !!attempt && recognized(remote,{...attempt.progress, linkId:attempt.id},'linkId');
          }
          if (missing(reply) && !cached(name)) {
            if (!attempt) {
              const id = token();
              career.profile.linkId = guest.linkId = id;
              const copy = {...clone(guest), name, linkId:id, savedAt:Date.now()};
              store.pendingLink = attempt = {id, name, progress:copy};
              if (!writeStore()) throw new Error('storage');
            }
            // On retries keep the exact transfer snapshot. Later guest play is replayed once.
            RiderLocale.text(message, '기록을 저장하고 있어요…');
            if (memoryOnly && !writeStore()) throw new Error('storage');
            await upload({...attempt.progress, name, linkId:attempt.id},pin);
            if (!current()) return;
            reply = await lookup(name,pin);
            if (!current()) return;
            if (!valid(reply,name) || !matches(reply.profile)) {
              RiderLocale.text(message, '서버 저장을 확인하지 못했어요. 기록은 이 기기에 있어요. 같은 이름으로 다시 시도하세요.'); return;
            }
          } else if (!valid(reply,name) || !matches(reply.profile)) {
            RiderLocale.text(message, '이미 사용 중인 이름이에요. 다른 이름을 정하세요.'); return;
          }
          readStore();
          if (store.guestId !== guestId || store.pendingLink?.id !== attempt.id) return;
          const later = {...store.guest, name};
          const merged = rebase(attempt.progress,later,reply.profile);
          (store.guestTransfers ||= {})[guestId] = name;
          store.sync[name] = {base:clone(reply.profile)};
          delete store.guest; delete store.guestId; delete store.pendingLink;
          activate(merged,name,pin,false);
          career.online = true;
          if (!same(merged,reply.profile)) schedule();
        }
        close();
        notice(linking ? '라이더 저장 완료' : '라이더를 불러왔어요',name);
      });
    } catch {
      if (current()) RiderLocale.text(message, '기록을 연결하지 못했어요. 기기에 보관된 기록으로 다시 시도할 수 있어요.');
    } finally { if (current()) submit.disabled = false; }
  }
  nameField.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); pinField.focus(); }
  });
  form.addEventListener('submit', submitRider);
  byId('switchBtn').addEventListener('click', () => open('load'));
  byId('linkRider').addEventListener('click', () => open('link'));
  byId('changeRiderMode').addEventListener('click', () => { setMode(mode === 'link' ? 'load' : 'link'); nameField.focus(); });
  byId('deviceRider').addEventListener('click', () => { useGuest(); close(); });
  byId('loginClose').addEventListener('click', close);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  window.addEventListener('offline', () => { career.online = false; clearTimeout(timer); });
  window.addEventListener('online', () => schedule());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && eligible()) schedule();
  });
  window.addEventListener('pagehide', () => {
    suspended = true; ++epoch; ++request; flight = null;
    clearTimeout(timer); clearTimeout(paintTimer);
    // Saves already live in the shared device journal; the next mode resumes the read/verify cycle.
  });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    suspended = false;
    if (dialog.open) close();
    function resume() {
      if (suspended) return;
      if (!canRefresh()) { paintTimer = setTimeout(resume,750); return; }
      restore();
    }
    resume();
  });
  return {restore, save};
}
