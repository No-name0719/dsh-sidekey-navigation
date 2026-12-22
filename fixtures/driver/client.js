/* Temporary in-app driver for local verification. Not part of the shipped bundle. */
window.__ModuleLoader__.load({
  id: '@local/dsh-sidekey-test-driver',
  factory(require) {
    'use strict';
    const React = require('react');
    const h = React.createElement;
    const PANEL_ID = 'sidekey-test-driver';
    if (!window.__sidekeyDriverLogs) {
      const bucket = window.__sidekeyDriverLogs = [];
      const push = (kind, args) => {
        try { bucket.push(kind + ': ' + args.map((item) => String(item && item.stack || item)).join(' ')); } catch {}
        if (bucket.length > 30) bucket.shift();
      };
      window.addEventListener('error', (event) => push('error', [event.message]));
      window.addEventListener('unhandledrejection', (event) => push('rejection', [event.reason]));
      const originalError = console.error;
      console.error = function (...args) { push('console.error', args); return originalError.apply(this, args); };
    }
    const tabs = [
      { id: 'overview', label: 'Overview' },
      { id: 'details', label: 'Details' },
      { id: 'history', label: 'History' },
    ];

    function TestPanel() {
      const [tab, setTab] = React.useState('overview');
      const [secondary, setSecondary] = React.useState('left');
      const [count, setCount] = React.useState(0);
      const tabStyle = (selected) => ({
        padding: '6px 14px',
        border: '1px solid var(--dsw-alias-border-l1, #667085)',
        borderRadius: '8px',
        background: selected ? 'var(--dsw-alias-interactive-bg-selected, #dbeafe)' : 'transparent',
        color: 'inherit',
        cursor: 'pointer',
      });
      return h('div', { style: { padding: '28px', color: 'var(--dsw-alias-label-primary, inherit)', fontFamily: 'sans-serif' } },
        h('h1', { style: { fontSize: '22px', marginBottom: '8px' } }, 'Side-key test panel'),
        h('p', { style: { marginBottom: '20px' } }, 'Third-party panel fixture with two tab lists and a counter.'),
        h('div', { role: 'tablist', 'aria-label': 'Test tabs', style: { display: 'flex', gap: '8px', marginBottom: '14px' } },
          tabs.map((item) => h('button', {
            key: item.id, id: 'driver-tab-' + item.id, type: 'button', role: 'tab',
            'aria-selected': tab === item.id, 'aria-controls': 'driver-panel-' + item.id,
            style: tabStyle(tab === item.id), onClick: () => setTab(item.id),
          }, item.label)),
        ),
        h('div', { id: 'driver-panel-' + tab, role: 'tabpanel', style: { minHeight: '64px', marginBottom: '20px' } },
          h('strong', null, 'Active test tab: ' + tab),
          h('p', null, 'Counter state: ' + count),
          h('button', { type: 'button', id: 'driver-increment', onClick: () => setCount((value) => value + 1), style: tabStyle(false) }, 'Increment counter'),
        ),
        h('div', { role: 'tablist', 'aria-label': 'Secondary tabs', 'data-sidekey-tablist': 'secondary', style: { display: 'flex', gap: '8px', marginBottom: '12px' } },
          ['left', 'right'].map((item) => h('button', {
            key: item, type: 'button', role: 'tab', 'aria-selected': secondary === item,
            style: tabStyle(secondary === item), onClick: () => setSecondary(item),
          }, 'Secondary ' + item)),
        ),
        h('p', null, 'Secondary selection: ' + secondary),
      );
    }

    function DriverIcon() {
      return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': true },
        h('path', { d: 'M3 8h9M9 4l4 4-4 4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }));
    }

    function DriverOverlay({ ctx }) {
      const [snapshot, setSnapshot] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [inspect, setInspect] = React.useState(null);
      const [target, setTarget] = React.useState('');
      const [probe, setProbe] = React.useState(null);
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
      const run = (operation) => async () => {
        setError(null);
        try {
          await operation();
        } catch (cause) {
          setError(String(cause));
        }
      };
      const button = { margin: '2px', padding: '5px 8px', fontSize: '12px', borderRadius: '6px', border: '1px solid #64748b', background: '#0f172a', color: '#f8fafc', cursor: 'pointer' };
      const service = ctx.get('sidekeyHistory');
      const debug = window.__dshSidekeyHistory;
      const inspectText = inspect ? JSON.stringify(inspect, null, 1) : 'press Inspect';
      const brief = snapshot && !snapshot.missing ? {
        service: Boolean(service),
        started: snapshot.started,
        busy: snapshot.busy,
        count: snapshot.count,
        index: snapshot.index,
        session: snapshot.sessionId,
        view: snapshot.activeView,
        last: snapshot.lastComputed,
        panels: snapshot.panels,
        result: snapshot.diagnostics.lastResult,
        input: snapshot.diagnostics.inputEvents.slice(-4),
        ignored: snapshot.diagnostics.ignored.slice(-6),
        entries: snapshot.entries.map((entry) => entry.index + (entry.active ? '*' : '') + ' ' + JSON.stringify(entry.route)),
        errors: snapshot.diagnostics.errors,
        probe: (() => { const node = document.querySelector('[data-sidekey-session-probe]'); return node ? node.getAttribute('data-sidekey-session-probe') : null; })(),
        activeTabs: Array.from(document.querySelectorAll('[role="tab"][aria-selected="true"]')).map((node) => node.textContent),
        logs: window.__sidekeyDriverLogs.slice(-5),
      } : snapshot || { pending: true };
      return h('div', {
        'data-sidekey-ignore': '', 'aria-label': 'Side-key test driver',
        style: { position: 'fixed', right: '16px', bottom: '16px', zIndex: 100000, width: '390px', maxWidth: '90vw', padding: '8px', borderRadius: '10px', background: '#111827', color: '#e5e7eb', font: '12px/1.4 Consolas, monospace', boxShadow: '0 8px 28px rgba(0,0,0,.35)' },
      },
      h('div', { style: { fontWeight: 700, marginBottom: '4px' } }, 'Side-key test driver'),
      h('div', null,
        h('button', { type: 'button', title: 'Invoke the public service back action', style: button, onClick: run(() => service && service.back()) }, 'svc Back'),
        h('button', { type: 'button', title: 'Invoke the public service forward action', style: button, onClick: run(() => service && service.forward()) }, 'svc Fwd'),
        h('button', { type: 'button', title: 'Open the third-party test panel', style: button, onClick: run(() => ctx.layout.selectPanel(PANEL_ID)) }, 'Open lab'),
        h('button', { type: 'button', title: 'Dispatch a cancelable DOM auxclick with button=3', style: button, onClick: run(() => { debug && debug.dispatchButton('back'); }) }, 'DOM X1'),
        h('button', { type: 'button', title: 'Dispatch a cancelable DOM auxclick with button=4', style: button, onClick: run(() => { debug && debug.dispatchButton('forward'); }) }, 'DOM X2'),
        h('button', { type: 'button', title: 'Dispatch pointerup, mouseup and auxclick for one Back press', style: button, onClick: run(() => {
          for (const type of ['pointerup', 'mouseup', 'auxclick']) {
            const Ctor = type === 'pointerup' ? PointerEvent : MouseEvent;
            document.body.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, button: 3 }));
          }
        }) }, 'DOM seq X1'),
        h('button', { type: 'button', title: 'Reload the renderer page', style: button, onClick: () => location.reload() }, 'Reload'),
        h('button', { type: 'button', title: 'Read tab-like DOM facts from the active panel', style: button, onClick: run(() => { setInspect(debug && debug.inspectTabs ? debug.inspectTabs() : { missing: true }); }) }, 'Inspect'),
        h('input', { 'aria-label': 'Control label to press over', value: target, placeholder: 'label text', onChange: (event) => setTarget(event.target.value), style: { margin: '2px', padding: '4px 6px', fontSize: '12px', width: '120px' } }),
        h('button', { type: 'button', title: 'Dispatch a Back event on the control with this label', style: button, onClick: run(() => { debug && debug.dispatchButton('back', { text: target }); }) }, 'X1 on text'),
        h('button', { type: 'button', title: 'Report what a real press over this label would hit', style: button, onClick: run(() => { setProbe(debug && debug.probeControl ? debug.probeControl(target) : { missing: true }); }) }, 'Probe text'),
      ),
      error ? h('div', { style: { color: '#fca5a5' } }, error) : null,
      probe ? h('pre', { 'data-testid': 'driver-probe', style: { margin: '6px 0 0', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '10px' } }, JSON.stringify(probe)) : null,
      h('pre', { 'data-testid': 'driver-status', style: { margin: '6px 0 0', maxHeight: '220px', overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '11px' } }, JSON.stringify(brief, null, 2)),
      h('pre', { 'data-testid': 'driver-inspect', style: { margin: '6px 0 0', maxHeight: '260px', overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '10px' } }, inspectText),
      )
    }

    return {
      inject: ['slots', 'layout'],
      apply(ctx) {
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'sidekey-test-driver', order: 900,
        }, (props) => h(DriverOverlay, { ctx })));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: PANEL_ID, order: 90, label: 'Side-key lab',
        }, DriverIcon));
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: PANEL_ID,
        }, TestPanel));
      },
    };
  },
});
