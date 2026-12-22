/* Temporary diagnostics overlay, embedded only when SIDEKEY_DEBUG_OVERLAY=1. Not part of the shipped bundle. */
function DebugOverlay({ ctx }) {
  const h = React.createElement;
  const [snapshot, setSnapshot] = React.useState(null);
  const [inspect, setInspect] = React.useState(null);
  const [probe, setProbe] = React.useState(null);
  const [target, setTarget] = React.useState('');
  const [error, setError] = React.useState(null);
  React.useEffect(() => {
    const read = () => {
      try {
        const service = ctx.get('sidekeyHistory');
        setSnapshot(service && typeof service.getSnapshot === 'function' ? service.getSnapshot() : { missing: true });
      } catch (cause) {
        setError(String(cause));
      }
    };
    read();
    const timer = setInterval(read, 150);
    return () => clearInterval(timer);
  }, []);
  React.useEffect(() => {
    const onKey = (event) => {
      if (!event.altKey) return;
      const debugApi = window.__dshSidekeyHistory;
      if (!debugApi) return;
      const fireKey = (type, buttonNumber) => {
        const Ctor = type === 'pointerup' ? PointerEvent : MouseEvent;
        document.body.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, button: buttonNumber }));
      };
      if (event.key === '1') { event.preventDefault(); void debugApi.back(); }
      else if (event.key === '2') { event.preventDefault(); void debugApi.forward(); }
      else if (event.key === '3') {
        event.preventDefault();
        fireKey('pointerup', 3);
        setTimeout(() => fireKey('mouseup', 3), 30);
        setTimeout(() => fireKey('auxclick', 3), 230);
      } else if (event.key === '4') {
        event.preventDefault();
        fireKey('auxclick', 3);
        setTimeout(() => fireKey('auxclick', 3), 160);
      } else if (event.key === '5') {
        // Click the control named in the label input, then press Back 30 ms later,
        // while the capture of that click is still pending.
        event.preventDefault();
        const wanted = (document.querySelector('input[aria-label="Control label"]')?.value ?? '').trim();
        const control = Array.from(document.querySelectorAll('button, a[href]'))
          .find((node) => node.offsetParent !== null && node.textContent.replace(/\s+/g, ' ').trim() === wanted);
        window.__alt5 = { wanted, found: Boolean(control), at: Date.now() };
        if (control) {
          control.click();
          setTimeout(() => fireKey('auxclick', 3), 30);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const run = (operation) => () => {
    setError(null);
    try {
      operation();
    } catch (cause) {
      setError(String(cause));
    }
  };
  const debug = window.__dshSidekeyHistory;
  const button = { margin: '2px', padding: '5px 8px', fontSize: '12px', borderRadius: '6px', border: '1px solid #64748b', background: '#0f172a', color: '#f8fafc', cursor: 'pointer' };
  const fire = (type, buttonNumber) => {
    const Ctor = type === 'pointerup' ? PointerEvent : MouseEvent;
    document.body.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, button: buttonNumber }));
  };
  const brief = snapshot && !snapshot.missing ? {
    started: snapshot.started,
    busy: snapshot.busy,
    count: snapshot.count,
    index: snapshot.index,
    sessionId: snapshot.sessionId ?? null,
    activeView: snapshot.activeView ?? null,
    alt5: window.__alt5 ?? null,
    last: snapshot.lastComputed,
    result: snapshot.diagnostics.lastResult,
    input: snapshot.diagnostics.inputEvents.slice(-4),
    ignored: snapshot.diagnostics.ignored.slice(-6),
    entries: snapshot.entries.map((entry) => entry.index + (entry.active ? '*' : '') + ' ' + JSON.stringify(entry.route)),
    errors: snapshot.diagnostics.errors,
  } : snapshot || { pending: true };
  const slim = inspect && !inspect.missing ? {
    panelId: inspect.panelId,
    groups: inspect.groups,
    embeds: inspect.embeds,
    modalBlockers: inspect.modalBlockers,
  } : inspect;
  return h('div', {
    'data-sidekey-ignore': '', 'aria-label': 'Side-key diagnostics',
    style: { position: 'fixed', right: '16px', bottom: '16px', zIndex: 100000, width: '420px', maxWidth: '90vw', padding: '8px', borderRadius: '10px', background: '#111827', color: '#e5e7eb', font: '12px/1.4 Consolas, monospace', boxShadow: '0 8px 28px rgba(0,0,0,.35)' },
  },
  h('div', { style: { fontWeight: 700, marginBottom: '4px' } }, 'Side-key diagnostics'),
  h('div', null,
    h('button', { type: 'button', style: button, onClick: run(() => { debug && debug.back(); }) }, 'svc Back'),
    h('button', { type: 'button', style: button, onClick: run(() => { debug && debug.forward(); }) }, 'svc Fwd'),
    h('button', { type: 'button', style: button, onClick: run(() => { debug && debug.dispatchButton('back'); }) }, 'DOM X1'),
    h('button', { type: 'button', style: button, onClick: run(() => { debug && debug.dispatchButton('forward'); }) }, 'DOM X2'),
    h('button', { type: 'button', style: button, onClick: run(() => { setInspect(debug ? debug.inspectTabs() : { missing: true }); }) }, 'Inspect'),
    h('button', { type: 'button', style: button, onClick: run(() => {
      fire('pointerup', 3);
      setTimeout(() => fire('mouseup', 3), 30);
      setTimeout(() => fire('auxclick', 3), 230);
    }) }, 'slow seq X1'),
    h('button', { type: 'button', style: button, onClick: run(() => {
      fire('auxclick', 3);
      setTimeout(() => fire('auxclick', 3), 160);
    }) }, 'double X1'),
  ),
  h('div', null,
    h('input', { 'aria-label': 'Control label', value: target, placeholder: 'label text', onChange: (event) => setTarget(event.target.value), style: { margin: '2px', padding: '4px 6px', fontSize: '12px', width: '130px' } }),
    h('button', { type: 'button', style: button, onClick: run(() => { debug && debug.dispatchButton('back', { text: target }); }) }, 'X1 on text'),
    h('button', { type: 'button', style: button, onClick: run(() => { setProbe(debug ? debug.probeControl(target) : { missing: true }); }) }, 'Probe text'),
  ),
  error ? h('div', { style: { color: '#fca5a5' } }, error) : null,
  h('pre', { 'data-testid': 'sidekey-status', style: { margin: '6px 0 0', maxHeight: '200px', overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '11px' } }, JSON.stringify(brief)),
  probe ? h('pre', { 'data-testid': 'sidekey-probe', style: { margin: '6px 0 0', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '10px' } }, JSON.stringify(probe)) : null,
  h('pre', { 'data-testid': 'sidekey-inspect', style: { margin: '6px 0 0', maxHeight: '220px', overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '10px' } }, slim ? JSON.stringify(slim) : 'press Inspect'),
  );
}
