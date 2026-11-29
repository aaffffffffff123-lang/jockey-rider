// Shared rider selection and device saves for both game modes.
function createRiderProfiles({career, key, normalize, apply, canRefresh, endpoint, game}) {
  const byId = id => document.getElementById(id);
  const dialog = byId('login'), form = byId('riderForm'), nameField = byId('loginName');
  const pinField = byId('loginPin'), message = byId('loginMsg'), submit = byId('loginBtn');
  let mode, request = 0, selection = 0, saveTimer = 0, serial = 0;
  let store = {list:{}, pins:{}, last:''};
  const own = (table, name) => Object.prototype.hasOwnProperty.call(table, name);

  function readStore() {
    try {
      const data = JSON.parse(localStorage.getItem(key));
      if (data && data.list) store = {...data, pins:data.pins || {}};
    } catch {}
    return store;
  }
  function writeStore() {
    try { localStorage.setItem(key, JSON.stringify(store)); } catch {}
  }
  function keep(removeGuest = false) {
    readStore();
    const p = career.profile;
    if (career.guest) {
      store.guest = p;
      store.last = '';
    } else {
      store.list[p.name] = p;
      if (career.pin) store.pins[p.name] = career.pin;
      store.last = p.name;
      if (removeGuest) { delete store.guest; delete store.pendingLink; }
    }
    writeStore();
  }
  function lookup(name, pin) {
    if (!endpoint) return Promise.resolve(null);
    return new Promise(resolve => {
      const callback = 'jrProfile' + Date.now().toString(36) + '_' + (++serial);
      const script = document.createElement('script');
      function finish(value) {
        clearTimeout(timer);
        delete window[callback];
        script.remove();
        resolve(value);
      }
      const timer = setTimeout(() => finish(null), 8000);
      window[callback] = finish;
      script.onerror = () => finish(null);
      const url = new URL(endpoint);
      url.search = new URLSearchParams({game, kind:'load', name, pin, callback, t:Date.now()});
      script.src = url;
      document.head.append(script);
    });
  }
  // Some server versions return only the game's known profile fields.
  function confirmedCopy(remote, guest, name) {
    if (!remote || !guest.linkId) return false;
    if (remote.linkId === guest.linkId) return true;
    const attempt = store.pendingLink;
    if (!attempt || attempt.name !== name || attempt.id !== guest.linkId) return false;
    function contains(actual, expected) {
      if (expected === null || typeof expected !== 'object') return actual === expected;
      return actual != null && Object.keys(expected).every(k => contains(actual[k], expected[k]));
    }
    return contains(remote, attempt.progress);
  }
  function upload(profile, pin) {
    const body = JSON.stringify({game, kind:'save', name:profile.name, pin, profile});
    return fetch(endpoint, {signal:globalThis.AbortSignal?.timeout?.(10000), method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'}, body, keepalive:true}).catch(() => {});
  }
  function flush() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (endpoint && career.online && !career.guest && career.pin) upload(career.profile, career.pin);
  }
  function save() {
    career.profile.savedAt = Date.now();
    keep();
    if (career.guest || !career.online) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 1000);
  }
  function activate(profile, name, pin, guest, online, removeGuest = false) {
    if (saveTimer) flush();
    ++selection;
    Object.assign(career, {profile:normalize(profile, name), pin, guest, online});
    keep(removeGuest);
    document.body.classList.toggle('device-rider', guest);
    byId('switchBtn').textContent = guest ? '라이더 불러오기' : '라이더 전환';
    apply();
  }
  function useGuest() {
    activate(readStore().guest, '게스트', '', true, false);
  }
  function cached(name) {
    return own(store.list, name) ? store.list[name] : null;
  }
  function acceptRemote(name, pin, remote) {
    const local = cached(name);
    const newer = local && (local.savedAt || 0) > (remote.savedAt || 0);
    activate(newer ? local : remote, name, pin, false, true);
    if (newer) flush();
  }
  async function restore() {
    readStore();
    const name = store.last, profile = cached(name);
    if (!name || !profile) { useGuest(); return; }
    const pin = store.pins[name] || '';
    activate(profile, name, pin, false, false);
    if (!/^\d{4}$/.test(pin)) return;
    const epoch = selection;
    const reply = await lookup(name, pin);
    if (selection !== epoch || !reply) return;
    if (reply.ok && reply.profile) {
      if (canRefresh()) acceptRemote(name, pin, reply.profile);
      else {
        career.online = true;
        if ((career.profile.savedAt || 0) > (reply.profile.savedAt || 0)) flush();
      }
    } else if (reply.reason === 'none') {
      career.online = true;
      flush();
    }
  }

  function setMode(next) {
    ++request;
    mode = next;
    const linking = mode === 'link';
    byId('riderTitle').textContent = linking ? '라이더 저장' : '라이더 불러오기';
    byId('riderHint').textContent = linking
      ? '새 이름과 숫자 4자리를 정하면 지금까지의 기록과 장비를 다른 기기에서도 이어갈 수 있어요.'
      : '저장할 때 정한 라이더 이름과 숫자 4자리를 입력하세요.';
    submit.textContent = linking ? '이 기록 저장하기' : '불러오기';
    byId('changeRiderMode').hidden = !career.guest;
    byId('changeRiderMode').textContent = linking ? '기존 라이더 불러오기' : '현재 기록을 새 이름으로 저장';
    byId('deviceRider').hidden = linking || career.guest || !readStore().guest;
    byId('recentNames').replaceChildren();
    if (!linking) {
      for (const name of Object.keys(store.list).reverse().slice(0, 8)) {
        const chip = document.createElement('button');
        chip.type = 'button'; chip.className = 'chip'; chip.textContent = name;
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
    if (!name || own(Object.prototype, name)) { message.textContent = '다른 라이더 이름을 입력하세요.'; nameField.focus(); return; }
    if (!/^\d{4}$/.test(pin)) { message.textContent = '비밀번호는 숫자 4자리예요.'; pinField.focus(); return; }
    const ticket = ++request;
    submit.disabled = true;
    message.textContent = '라이더를 확인하고 있어요…';
    try {
      readStore();
      const reply = await lookup(name, pin);
      if (ticket !== request) return;
      if (mode === 'load') {
        if (reply && reply.ok && reply.profile) acceptRemote(name, pin, reply.profile);
        else if ((!reply || reply.reason === 'none') && cached(name) && store.pins[name] === pin) {
          activate(cached(name), name, pin, false, !!reply);
          if (reply) flush();
        } else {
          message.textContent = !reply ? '서버에 연결하지 못했어요. 잠시 후 다시 시도하세요.'
            : reply.reason === 'none' ? '저장된 라이더 이름을 찾을 수 없어요.' : '이름과 비밀번호를 다시 확인하세요.';
          return;
        }
      } else {
        if (!reply) { message.textContent = '서버에 연결하지 못했어요. 기록은 이 기기에 있어요.'; return; }
        const guest = career.profile;
        const alreadyLinked = reply.ok && confirmedCopy(reply.profile, guest, name);
        if (!alreadyLinked && (reply.reason !== 'none' || cached(name))) {
          message.textContent = '이미 사용 중인 이름이에요. 다른 이름을 정하세요.'; return;
        }
        if (!alreadyLinked) {
          guest.linkId ||= Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('');
          keep();
          const copy = {...guest, name, savedAt:Date.now()};
          const {linkId, savedAt, ...progress} = copy;
          store.pendingLink = {id:linkId, name, progress};
          writeStore();
          message.textContent = '기록을 저장하고 있어요…';
          // Apps Script may accept the POST even when the browser cannot read its response.
          await upload(copy, pin);
          if (ticket !== request) return;
          const check = await lookup(name, pin);
          if (ticket !== request) return;
          if (!check || !check.ok || !confirmedCopy(check.profile, guest, name)) {
            message.textContent = '서버 저장을 확인하지 못했어요. 기록은 이 기기에 있어요. 같은 이름으로 다시 시도하세요.'; return;
          }
        }
        activate({...guest, name, savedAt:Date.now()}, name, pin, false, true, true);
        flush();
      }
      close();
      const status = byId('riderStatus');
      status.textContent = name + (mode === 'link' ? ' · 라이더 저장 완료' : ' · 라이더를 불러왔어요');
      status.hidden = false;
      clearTimeout(status.hideTimer);
      status.hideTimer = setTimeout(() => { status.hidden = true; }, 3500);
    } catch {
      if (ticket === request) message.textContent = '기록을 연결하지 못했어요. 잠시 후 다시 시도하세요.';
    } finally { if (ticket === request) submit.disabled = false; }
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
  document.addEventListener('visibilitychange', () => { if (document.hidden && saveTimer) flush(); });
  window.addEventListener('pagehide', () => { if (saveTimer) flush(); });
  window.addEventListener('pageshow', event => { if (event.persisted && canRefresh()) restore(); });
  return {restore, save};
}
