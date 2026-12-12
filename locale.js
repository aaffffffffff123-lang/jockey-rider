// Keep translated display copy separate from profile data and race records.
const RiderLocale = (() => {
  const tags = ['ko', 'en', 'ja', 'zh-Hans', 'zh-Hant'];
  const key = 'jockey-rider.language';
  const originals = new WeakMap();
  const attributes = new WeakMap();
  const cache = new Map();
  let choice = 'auto';
  try {
    const saved = localStorage.getItem(key);
    if (tags.includes(saved)) choice = saved;
  } catch {}
  function resolve() {
    if (choice !== 'auto') return choice;
    for (const tag of [...(navigator.languages || []), navigator.language || '']) {
      const [lang, ...parts] = tag.toLowerCase().split(/[-_]/);
      if (lang === 'zh') {
        if (parts.includes('hans')) return 'zh-Hans';
        return parts.some(p => ['hant','tw','hk','mo'].includes(p)) ? 'zh-Hant' : 'zh-Hans';
      }
      if (tags.includes(lang)) return lang;
    }
    return 'ko';
  }
  let language = resolve();
  document.documentElement.lang = language;
  const patterns = Object.keys(riderMessages).filter(k => k.includes('{'))
    .sort((a,b) => b.length-a.length).map(k => {
      const slots = [];
      const pattern = k.split(/(\{[ns]\d+\})/).map(chunk => {
        if (!chunk.startsWith('{')) return chunk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        slots.push(Number(chunk.slice(2,-1)));
        return chunk[1] === 'n' ? '([\\d.,:]+)' : '(.+?)';
      }).join('');
      return {k, slots, re:new RegExp('^'+pattern+'$')};
    });
  function translate(raw) {
    if (language === 'ko' || (!/[가-힣]/.test(raw) && !Object.hasOwn(riderMessages,raw))) return raw;
    if (cache.has(raw)) return cache.get(raw);
    const col = tags.indexOf(language)-1;
    let out = Object.hasOwn(riderMessages,raw) ? riderMessages[raw][col] : undefined;
    if (out === undefined && raw !== raw.trim()) out = raw.replace(raw.trim(), () => translate(raw.trim()));
    // Composite HUD and shop labels join authored phrases with a middle dot.
    // Keep multi-part course descriptions intact when a distance precedes them.
    if (out === undefined && raw.includes(' · ')) {
      const cut = raw.indexOf(' · ');
      out = translate(raw.slice(0,cut)) + ' · ' + translate(raw.slice(cut+3));
    }
    if (out === undefined) {
      for (const {k,re,slots} of patterns) {
        const m = re.exec(raw);
        if (!m) continue;
        out = riderMessages[k][col].replace(/\{(\d+)\}/g, (_,i) => translate(m[1+slots.indexOf(Number(i))]));
        break;
      }
    }
    if (out === undefined) out = raw;
    if (cache.size >= 512) cache.clear();
    cache.set(raw,out);
    return out;
  }
  function text(el,value) {
    const raw = String(value ?? '');
    let node = el;
    if (node.nodeType !== Node.TEXT_NODE) {
      if (el.childNodes.length !== 1 || el.firstChild.nodeType !== Node.TEXT_NODE) el.textContent = raw;
      node = el.firstChild;
      if (!node) return;
    }
    if (/[가-힣]/.test(raw)) originals.set(node,raw);
    else originals.delete(node);
    const out = translate(raw);
    if (node.data !== out) node.data = out;
  }
  function attr(el,name,raw) {
    if (!attributes.has(el)) attributes.set(el,{});
    attributes.get(el)[name] = raw;
    el.setAttribute(name,translate(raw));
  }
  function localize(root) {
    const walker = document.createTreeWalker(root,NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,{
      acceptNode(n) {
        return n.nodeType === 1 && n.matches('script,style,textarea,[translate="no"]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      }
    });
    let n;
    while ((n = walker.nextNode())) {
      if (n.nodeType === 3) {
        const raw = originals.get(n) ?? n.data;
        if (/[가-힣]/.test(raw)) text(n,raw);
      } else {
        for (const k of ['aria-label','placeholder','title','data-guest-label']) {
          const raw = attributes.get(n)?.[k] ?? n.getAttribute(k);
          if (raw && /[가-힣]/.test(raw)) attr(n,k,raw);
        }
      }
    }
  }
  function html(el,source) { el.innerHTML = source; if (source) localize(el); }
  function refresh() {
    const next = resolve();
    if (next !== language) {
      language = next;
      cache.clear();
      document.documentElement.lang = next;
      localize(document.documentElement);
      window.dispatchEvent(new Event('rider-language'));
    }
    for (const select of document.querySelectorAll('[data-rider-language]')) select.value = choice;
  }
  document.addEventListener('change',e => {
    if (!e.target.matches('[data-rider-language]')) return;
    choice = e.target.value;
    try {
      if (choice === 'auto') localStorage.removeItem(key);
      else localStorage.setItem(key,choice);
    } catch {}
    refresh();
  });
  window.addEventListener('languagechange',refresh);
  window.addEventListener('storage',e => {
    if (e.key !== key && e.key !== null) return;
    choice = tags.includes(e.newValue) ? e.newValue : 'auto';
    refresh();
  });
  return {translate,text,attr,html,init(){ localize(document.documentElement); refresh(); }};
})();
