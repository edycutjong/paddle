import { h, openEvents } from '/static/lib.js';
const log = document.getElementById('log'), st = document.getElementById('rlstate');
let n = 0;
openEvents('/events?relay=1', {
  relay: r => {
    const bits = Object.entries(r).filter(([k, v]) => !['line', 'paddle', 'type', 'dir', 'dtMs'].includes(k) && v != null && v !== '').map(([k, v]) => `${k}=${typeof v === 'string' ? '“' + v.trim() + '”' : v}`);
    log.prepend(h('div', {}, h('span', { text: `+${r.dtMs} ms` }), h('span', { class: r.dir === 'in' ? 't-in' : 't-out', text: r.dir === 'in' ? '← in' : 'out →' }),
      h('span', {}, h('span', { class: 'chip', text: r.type })), h('span', { text: `paddle ${r.paddle} · ${bits.join(' · ')}` })));
    if (++n > 400) log.lastChild.remove();
  },
}, s => { st.textContent = s === 'live' ? 'Connected. Waiting for a call: the stream is empty when nobody is on the line.' : 'Reconnecting…'; });
