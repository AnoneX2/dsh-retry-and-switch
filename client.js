window.__ModuleLoader__.load({
  id: 'dsh-retry-and-switch',
  factory(require) {
    const React = require('react');
    const ReactDOM = require('react-dom');
    const h = React.createElement;
    const { useEffect, useRef, useState } = React;
    const NS = 'retryAndSwitch';
    let retryToastState = null;
    let retryToastSeq = 0;
    const retryToastQueue = [];
    const retryToastListeners = new Set();
    function publishRetryToast(text) {
      retryToastQueue.push(text);
      if (retryToastState !== null) return;
      retryToastState = { text: retryToastQueue.shift(), seq: ++retryToastSeq };
      for (const listener of retryToastListeners) listener();
    }
    function dismissRetryToast() {
      retryToastState = retryToastQueue.length ? { text: retryToastQueue.shift(), seq: ++retryToastSeq } : null;
      for (const listener of retryToastListeners) listener();
    }
    const retryToastHooks = { toast: {
      getSnapshot: () => retryToastState,
      subscribe(listener) {
        retryToastListeners.add(listener);
        return () => retryToastListeners.delete(listener);
      },
    } };

    // This bundle is a single classic script in the Web module table, so it cannot
    // `require` a package subpath: every module it needs must be a platform seed.
    // The Host Remote contribution is therefore declared inline, mirroring remote.js
    // (whose descriptor text is asserted against these endpoints in the test suite).
    // The Client Registry validates every strict codec: it needs a non-empty type
    // symbol and a create() factory even though this bundle never parses with it.
    function codec(typeSymbol, description) {
      return {
        mode: 'strict',
        typeSymbol,
        description,
        create: () => ({
          parse: (value) => value,
          safeParse: (value) => ({ success: true, data: value }),
        }),
      };
    }
    const SESSION_ID_CODEC = codec('dsh-retry-and-switch#SessionId', 'Live Session id.');
    const SETTINGS_CODEC = codec('dsh-retry-and-switch#RetryAndSwitchSettings', 'Per-session retry and switch settings.');
    const CATALOG_CODEC = codec('dsh-retry-and-switch#ModelCatalog', 'Provider groups with their models and reasoning strengths.');
    const CURSOR_CODEC = codec('dsh-retry-and-switch#RetryStatusCursor', 'Last observed retry notification sequence.');
    const RETRY_STATUS_CODEC = codec('dsh-retry-and-switch#RetryStatus', 'Transient session-scoped retry notifications.');
    function directDescriptor(method, description, parameters, result) {
      return {
        id: `dsh-retry-and-switch#${NS}/${method}`,
        namespace: NS,
        method,
        service: NS,
        description,
        invocation: { kind: 'direct' },
        parameters: parameters.map(([name, parameterCodec]) => ({
          name,
          wire: name,
          source: 'json',
          codec: parameterCodec,
          strictCodec: parameterCodec,
        })),
        result,
      };
    }
    const retryAndSwitchRemote = {
      package: 'dsh-retry-and-switch',
      descriptors: [
        directDescriptor('get', 'Read per-session Retry & Switch settings.', [['sessionId', SESSION_ID_CODEC]], SETTINGS_CODEC),
        directDescriptor('set', 'Persist per-session Retry & Switch settings.', [['sessionId', SESSION_ID_CODEC], ['settings', SETTINGS_CODEC]], SETTINGS_CODEC),
        directDescriptor('catalog', 'Read the currently available provider/model catalog.', [], CATALOG_CODEC),
        directDescriptor('retryStatus', 'Read transient retry notifications for a live Session.', [['sessionId', SESSION_ID_CODEC], ['after', CURSOR_CODEC]], RETRY_STATUS_CODEC),
      ],
    };
    // The Host returns provider groups directly; older UI code expected `{ groups }`.
    function catalogGroups(catalog) {
      if (Array.isArray(catalog)) return catalog;
      return Array.isArray(catalog?.groups) ? catalog.groups : [];
    }

    function RetryStatusToast({ useToast, dismiss, t }) {
      const toast = useToast((current) => current);
      useEffect(() => {
        if (!toast) return undefined;
        const timer = setTimeout(dismiss, 6500);
        return () => clearTimeout(timer);
      }, [toast?.seq]);
      if (!toast) return null;
      return h('div', {
        role: 'status', 'aria-live': 'polite',
        style: {
          position: 'fixed', right: 20, bottom: 20, zIndex: 20000,
          maxWidth: 'min(460px, calc(100vw - 32px))', boxSizing: 'border-box',
          padding: '11px 14px', borderRadius: 10,
          color: 'var(--dsw-alias-label-primary, #20232a)',
          background: 'var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #fff))',
          border: '1px solid var(--dsw-alias-border-l1, #d9dce1)',
          boxShadow: 'var(--dsw-elevation-prominent, 0 8px 28px #0005)',
          fontSize: 13, lineHeight: '19px',
        },
      }, h('span', null, toast.text), h('button', {
        type: 'button', onClick: dismiss, 'aria-label': t('dismiss'),
        style: { marginLeft: 10, border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer' },
      }, '×'));
    }

    function RetryAndSwitchControls({ sessionId, t, readState, setState, readCatalog, readRetryStatus, subscribeCatalog, subscribeSettings, subscribeCredentials, subscribeCredentialRef }) {
      const [state, setStateLocal] = useState(null);
      const [groups, setGroups] = useState([]);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);
      const [expanded, setExpanded] = useState(false);
      const [isNarrow, setIsNarrow] = useState(() => {
        if (typeof window === 'undefined') return false;
        // Touch-capable desktop browsers may report coarse pointers/maxTouchPoints.
        // Use the actual available layout width for the sheet breakpoint so a wide
        // desktop does not open a viewport-sized bottom sheet.
        return window.innerWidth <= 720;
      });
      const rootRef = useRef(null);
      const popoverRef = useRef(null);
      const confirmedRef = useRef(null);
      const retryCursorRef = useRef({ sessionId: null, seq: 0, ready: false });
      function fail(reason) {
        const message = reason instanceof Error ? reason.message : String(reason ?? 'unknown error');
        setStateLocal(null);
        setError(message);
        console.warn('[retry-and-switch]', message);
      }
      function applyServer(next) {
        confirmedRef.current = next;
        setStateLocal(next);
      }
      function withConfirmedNumbers(nextSettings) {
        const fallback = confirmedRef.current;
        const payload = { ...nextSettings };
        if (!Number.isInteger(payload.retryIntervalMs)) payload.retryIntervalMs = fallback?.retryIntervalMs ?? 3000;
        if (payload.maxRetries !== null && !Number.isInteger(payload.maxRetries)) payload.maxRetries = fallback?.maxRetries ?? null;
        return payload;
      }

      async function load() {
        setError(null);
        try {
          applyServer(await readState(sessionId));
        } catch (reason) {
          fail(reason);
          return;
        }
        try {
          setGroups(catalogGroups(await readCatalog()));
        } catch (reason) {
          console.warn('[retry-and-switch] model catalog failed:', reason);
        }
      }
      useEffect(() => {
        const media = window.matchMedia('(max-width: 720px)');
        const update = () => setIsNarrow(media.matches);
        update();
        if (media.addEventListener) media.addEventListener('change', update);
        else media.addListener(update);
        window.addEventListener('resize', update);
        return () => {
          if (media.removeEventListener) media.removeEventListener('change', update);
          else media.removeListener(update);
          window.removeEventListener('resize', update);
        };
      }, []);

      async function syncCatalog() {
        try {
          const [catalog, saved] = await Promise.all([readCatalog(), readState(sessionId)]);
          const groupsNow = catalogGroups(catalog);
          setGroups(groupsNow);
          const failedProviders = new Set(groupsNow.filter((group) => group.error).map((group) => group.provider));
          const modelIds = new Map(groupsNow.map((group) => [group.provider, new Set((group.models ?? []).map((model) => model.model))]));
          const pool = saved.pool ?? [];
          const retained = pool.filter((route) => failedProviders.has(route.provider) || modelIds.get(route.provider)?.has(route.model));
          if (retained.length !== pool.length) {
            const updated = await setState(sessionId, { ...saved, pool: retained });
            applyServer(updated);
          } else {
            applyServer(saved);
          }
          setError(null);
        } catch (reason) {
          // Keep the last known-good catalog and selections if refresh fails.
          console.warn('[retry-and-switch] catalog refresh failed:', reason);
        }
      }

      useEffect(() => {
        if (!expanded) return undefined;
        let refreshTimer;
        const refreshCatalog = () => {
          clearTimeout(refreshTimer);
          refreshTimer = setTimeout(syncCatalog, 120);
        };
        const interval = setInterval(syncCatalog, 15000);
        const closeOnEscape = (event) => { if (event.key === 'Escape') setExpanded(false); };
        const closeOutside = (event) => {
          if (!rootRef.current?.contains(event.target) && !popoverRef.current?.contains(event.target)) setExpanded(false);
        };
        const unlistenCatalog = subscribeCatalog(refreshCatalog);
        const unlistenSettings = subscribeSettings(refreshCatalog);
        const unlistenCredentials = subscribeCredentials(refreshCatalog);
        const unlistenCredentialRef = subscribeCredentialRef(refreshCatalog);
        document.addEventListener('keydown', closeOnEscape);
        if (!isNarrow) document.addEventListener('pointerdown', closeOutside);
        return () => {
          clearTimeout(refreshTimer);
          clearInterval(interval);
          unlistenCatalog();
          unlistenSettings();
          unlistenCredentials();
          unlistenCredentialRef();
          document.removeEventListener('keydown', closeOnEscape);
          document.removeEventListener('pointerdown', closeOutside);
        };
      }, [expanded, isNarrow, sessionId, readCatalog]);

      useEffect(() => {
        let live = true;
        let polling = false;
        const mountedAt = Date.now();
        retryCursorRef.current = { sessionId, seq: 0, ready: false };
        const poll = async () => {
          if (polling || !live) return;
          polling = true;
          try {
            const cursor = retryCursorRef.current;
            const snapshot = await readRetryStatus(sessionId, cursor.sessionId === sessionId ? cursor.seq : 0);
            if (!live) return;
            const wasReady = cursor.sessionId === sessionId && cursor.ready;
            const unseen = snapshot.events ?? [];
            retryCursorRef.current = { sessionId, seq: snapshot.latestSeq ?? cursor.seq, ready: true };
            // Establish a baseline on the first read, but still show a retry that
            // landed after this header mounted and before its initial RPC resolved.
            const visible = wasReady ? unseen : unseen.filter((event) => event.at >= mountedAt);
            for (const event of visible) publishRetryToast(event.text);
          } catch (reason) {
            console.warn('[retry-and-switch] retry status poll failed:', reason);
          } finally { polling = false; }
        };
        void poll();
        const timer = setInterval(poll, 1200);
        setStateLocal(null);
        setGroups([]);
        setError(null);
        (async () => {
          try {
            const freshState = await readState(sessionId);
            if (!live) return;
            applyServer(freshState);
          } catch (reason) {
            if (live) fail(reason);
            return;
          }
          try {
            const catalog = await readCatalog();
            if (live) setGroups(catalogGroups(catalog));
          } catch (reason) {
            console.warn('[retry-and-switch] model catalog failed:', reason);
          }
        })();
        return () => { live = false; clearInterval(timer); };
      }, [sessionId]);

      async function commit(nextSettings) {
        if (busy || state === null) return;
        setBusy(true);
        setError(null);
        try { applyServer(await setState(sessionId, withConfirmedNumbers(nextSettings))); }
        catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
        finally { setBusy(false); }
      }
      function selectedFor(provider, model) {
        return state?.pool?.find((item) => item.provider === provider && item.model === model);
      }
      async function toggleModel(provider, model) {
        if (!state) return;
        const pool = [...(state.pool ?? [])];
        const index = pool.findIndex((item) => item.provider === provider && item.model === model);
        if (index >= 0) pool.splice(index, 1);
        else pool.push({ provider, model, reasoningEffort: null });
        await commit({ ...state, pool });
      }
      async function setEffort(provider, model, effort) {
        const pool = (state?.pool ?? []).map((item) => item.provider === provider && item.model === model
          ? { ...item, reasoningEffort: effort || null } : item);
        await commit({ ...state, pool });
      }
      async function applyInterval(value) {
        const parsed = Number(value);
        if (Number.isSafeInteger(parsed) && parsed >= 0) await commit({ ...state, retryIntervalMs: parsed });
      }
      async function applyLimit(value) {
        if (value === '') return commit({ ...state, maxRetries: null });
        const parsed = Number(value);
        if (Number.isSafeInteger(parsed) && parsed >= 0) await commit({ ...state, maxRetries: parsed });
      }

      const disabled = busy || state === null;
      const pool = state?.pool ?? [];
      const colorScheme = typeof document !== 'undefined' && document.body?.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light';
      const fallbackText = colorScheme === 'dark' ? '#f1f3f5' : '#20232a';
      const fallbackMuted = colorScheme === 'dark' ? '#b7bcc4' : '#5b6270';
      const fallbackTertiary = colorScheme === 'dark' ? '#9299a3' : '#727985';
      const fallbackSurface = colorScheme === 'dark' ? '#202124' : '#ffffff';
      const fallbackBorder = colorScheme === 'dark' ? '#45484d' : '#d9dce1';
      const iconColor = error ? `var(--dsw-alias-label-tertiary, ${fallbackTertiary})`
        : state?.enabled ? `var(--dsw-alias-label-primary, ${fallbackText})`
          : `var(--dsw-alias-label-tertiary, ${fallbackTertiary})`;
      const panel = h('div', {
        ref: popoverRef,
        role: 'dialog',
        'aria-label': t('label'),
        'aria-modal': isNarrow ? true : undefined,
        style: {
          position: 'relative',
          zIndex: 1,
          width: '100%',
          maxWidth: '100%',
          maxHeight: isNarrow ? 'min(82dvh, 760px)' : 'min(72vh, 520px)',
          overflowX: 'hidden', overflowY: 'auto', overscrollBehavior: 'contain',
          boxSizing: 'border-box', padding: isNarrow ? '16px 16px max(20px, env(safe-area-inset-bottom))' : 12,
          display: 'grid', gap: 10, minWidth: 0, color: `var(--dsw-alias-label-primary, ${fallbackText})`,
          colorScheme,
          background: `var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, ${fallbackSurface}))`,
          border: `1px solid var(--dsw-alias-border-l1, ${fallbackBorder})`,
          borderRadius: isNarrow ? '16px 16px 0 0' : 12,
          boxShadow: isNarrow ? '0 -6px 28px #0005' : 'var(--dsw-elevation-prominent, 0 8px 28px #0005)',
          '--dsw-elevation-stroke-color': 'var(--dsw-alias-border-l1)',
          '--dsh-scrollbar-thumb': 'var(--dsw-alias-scrollbar-bg-l2)',
          '--dsh-scrollbar-thumb-hover': 'var(--dsw-alias-scrollbar-hover-l2)',
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
          h('strong', { style: { fontSize: 13 } }, t('label')),
          h('button', { type: 'button', onClick: () => setExpanded(false), 'aria-label': t('close'), style: { border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 18 } }, '×'),
        ),
        error ? h('div', { style: { display: 'grid', gap: 6 } },
          h('span', { style: { fontSize: 11, lineHeight: '15px', color: `var(--dsw-alias-label-secondary, ${fallbackMuted})`, overflowWrap: 'anywhere' } }, error),
          h('button', { type: 'button', onClick: load, disabled: busy }, t('reload')),
        ) : null,
        state === null || error ? null : h(React.Fragment, null,
          h('button', {
            type: 'button', role: 'switch', 'aria-checked': state.enabled === true,
            disabled, onClick: () => commit({ ...state, enabled: !state.enabled }),
            style: { justifySelf: 'start', appearance: 'none', border: `1px solid var(--dsw-alias-border-l2, ${fallbackBorder})`, borderRadius: 999, padding: '5px 11px', font: 'inherit', fontSize: 12, color: 'inherit', background: state.enabled ? 'var(--dsw-alias-interactive-bg-hover, #35383d)' : 'transparent', cursor: disabled ? 'wait' : 'pointer' },
          }, `${t('enabled')}: ${state.enabled ? t('yes') : t('no')}`),
          h('div', { style: { display: 'grid', gridTemplateColumns: isNarrow ? 'auto minmax(52px,1fr) auto auto minmax(48px,.8fr)' : 'auto minmax(62px,1fr) auto auto minmax(52px,.8fr)', gap: 6, alignItems: 'center', minWidth: 0, fontSize: 12 } },
            h('label', null, t('interval')),
            h('input', { type: 'number', min: 0, step: 100, value: state.retryIntervalMs, disabled: busy, onChange: (event) => { const value = event.target.value; setStateLocal({ ...state, retryIntervalMs: value === '' ? '' : Number(value) }); }, onBlur: (event) => applyInterval(event.target.value), style: { width: '100%', minWidth: 0, height: 30, boxSizing: 'border-box', color: `var(--dsw-alias-label-primary, ${fallbackText})`, background: `var(--dsw-alias-bg-layer-1, ${fallbackSurface})`, border: `1px solid var(--dsw-alias-border-l3, ${fallbackBorder})`, borderRadius: 6, padding: '3px 6px', font: 'inherit', colorScheme } }),
            h('span', null, 'ms'),
            h('label', null, t('limit')),
            h('input', { type: 'number', min: 0, step: 1, value: state.maxRetries === null ? '' : state.maxRetries, placeholder: t('infinite'), disabled: busy, onChange: (event) => { const value = event.target.value; setStateLocal({ ...state, maxRetries: value === '' ? null : Number(value) }); }, onBlur: (event) => applyLimit(event.target.value), style: { width: '100%', minWidth: 0, height: 30, boxSizing: 'border-box', color: `var(--dsw-alias-label-primary, ${fallbackText})`, background: `var(--dsw-alias-bg-layer-1, ${fallbackSurface})`, border: `1px solid var(--dsw-alias-border-l3, ${fallbackBorder})`, borderRadius: 6, padding: '3px 6px', font: 'inherit', colorScheme } }),
          ),
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12 } },
            h('strong', null, `${t('pool')} (${pool.length})`),
            h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--dsw-alias-label-tertiary, #9299a3)' } },
              t('poolOrder'),
              h('button', { type: 'button', onClick: syncCatalog, title: t('refreshModels'), 'aria-label': t('refreshModels'), style: { border: 0, borderRadius: 6, background: 'transparent', color: 'inherit', cursor: 'pointer', padding: 3, display: 'inline-flex' } },
                h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
                  h('path', { d: 'M20 7v5h-5M4 17v-5h5', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
                  h('path', { d: 'M5.6 9A7 7 0 0 1 18 6l2 2M4 16l2 2a7 7 0 0 0 12.4-3', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
                ),
              ),
            ),
          ),
          h('div', { style: { display: 'grid', gap: 10 } },
            groups.map((group) => h('section', { key: group.provider, style: { display: 'grid', gap: 3, minWidth: 0, padding: '8px 10px', border: `1px solid var(--dsw-alias-border-l2, ${fallbackBorder})`, borderRadius: 8, background: 'var(--dsw-alias-bg-layer-1, transparent)' } },
              h('div', { style: { fontSize: 11, fontWeight: 600, color: 'var(--dsw-alias-label-secondary, #b7bcc4)', padding: '0 2px 3px' } }, group.providerName || group.provider),
              ...(group.models ?? []).map((model) => {
                const selected = selectedFor(group.provider, model.model);
                const efforts = model.reasoningEfforts ?? [];
                return h('div', { key: `${group.provider}/${model.model}`, style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: 6, alignItems: 'center', minWidth: 0, fontSize: 12 } },
                  h('label', { style: { display: 'flex', gap: 6, alignItems: 'center', minWidth: 0, overflowWrap: 'anywhere', cursor: busy ? 'wait' : 'pointer' } },
                    h('input', { type: 'checkbox', checked: Boolean(selected), disabled: busy, onChange: () => toggleModel(group.provider, model.model) }),
                    h('span', { style: { lineHeight: '17px' } }, model.name || model.model),
                  ),
                  selected && efforts.length ? h('select', { value: selected.reasoningEffort ?? '', disabled: busy, title: t('thinking'), onChange: (event) => setEffort(group.provider, model.model, event.target.value), style: { boxSizing: 'border-box', width: 'min(132px, 38vw)', minWidth: 0, height: 28, padding: '2px 6px', fontSize: 11, color: `var(--dsw-alias-label-primary, ${fallbackText})`, background: `var(--dsw-alias-bg-layer-1, ${fallbackSurface})`, border: `1px solid var(--dsw-alias-border-l3, ${fallbackBorder})`, borderRadius: 6, colorScheme: 'dark light' } },
                    h('option', { value: '' }, `${t('default')}${model.defaultEffort ? ` (${model.defaultEffort})` : ''}`),
                    efforts.map((effort) => h('option', { key: effort.id, value: effort.id }, effort.name || effort.id)),
                  ) : selected ? h('span', { title: t('thinkingUnavailable'), style: { opacity: 0.65, fontSize: 10, maxWidth: 98, textAlign: 'right' } }, t('thinkingUnavailable')) : null,
                );
              }),
            )),
            groups.length === 0 ? h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary, #9299a3)' } }, t('noModels')) : null,
          ),
        ),
      );
      const popover = expanded ? ReactDOM.createPortal(h('div', {
        onPointerDown: (event) => { if (event.target === event.currentTarget) setExpanded(false); },
        style: {
          position: 'fixed', inset: 0, zIndex: 10000, display: 'flex',
          alignItems: isNarrow ? 'flex-end' : 'flex-start',
          justifyContent: isNarrow ? 'center' : 'flex-end',
          padding: isNarrow ? 0 : '56px 24px 24px',
          boxSizing: 'border-box',
          background: isNarrow ? 'var(--dsw-alias-bg-mask-drop, #0008)' : 'transparent',
          backdropFilter: isNarrow ? 'blur(2px)' : undefined,
        },
      }, h('div', {
        onPointerDown: (event) => event.stopPropagation(),
        style: {
          boxSizing: 'border-box',
          width: isNarrow ? '100%' : 'min(420px, calc(100vw - 48px))',
          maxWidth: isNarrow ? '100%' : 'min(420px, calc(100vw - 48px))',
          maxHeight: isNarrow ? 'min(82dvh, 760px)' : 'min(76vh, 620px)',
          minWidth: 0,
        },
      }, panel)), document.body) : null;

      return h('div', { ref: rootRef, style: { position: 'relative', display: 'inline-flex', alignItems: 'center' } },
        h('button', {
          type: 'button',
          'aria-label': `${t('label')} — ${state === null ? t('loading') : error ? t('failed') : state.enabled ? t('enabled') : t('disabled')}`,
          'aria-expanded': expanded,
          'aria-haspopup': 'dialog',
          title: `${t('label')}: ${state === null ? t('loading') : error ? t('failed') : state.enabled ? t('enabled') : t('disabled')}`,
          onPointerDown: (event) => { event.stopPropagation(); setExpanded((open) => !open); },
          onClick: (event) => { event.preventDefault(); event.stopPropagation(); },
          style: {
            width: 30, height: 30, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            padding: 0, borderRadius: 8, border: '1px solid transparent',
            background: expanded
              ? colorScheme === 'dark'
                ? 'var(--dsw-alias-interactive-bg-hover, #34373c)'
                : 'var(--dsw-alias-fill-l1, #f2f4f7)'
              : 'transparent',
            borderColor: expanded ? `var(--dsw-alias-border-l2, ${fallbackBorder})` : 'transparent',
            color: iconColor, cursor: 'pointer', position: 'relative',
          },
        },
          h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
            h('path', { d: 'M20 7v5h-5M4 17v-5h5', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
            h('path', { d: 'M5.6 9A7 7 0 0 1 18 6l2 2M4 16l2 2a7 7 0 0 0 12.4-3', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
          ),
          state?.enabled ? h('span', { style: { position: 'absolute', width: 7, height: 7, right: 2, top: 2, borderRadius: '50%', background: '#4b9b78', boxShadow: '0 0 0 2px var(--dsw-alias-bg-layer-1, #fff)' } }) : null,
        ),
        popover,
      );
    }

    return {
      inject: ['slots', 'remote', 'locale'],
      async apply(ctx) {
        // Cordis rejects `ctx.remote.retryAndSwitch` unless that exact service is
        // injected, so the namespace is reached through a child ctx created by
        // ctx.inject() AFTER this plugin mounts it. Awaiting the mount alone is not
        // enough: the namespace service appears only once the mount has settled.
        let mountFailure = null;
        let namespaceCtx;
        let unmountRemote = null;
        const mount = ctx.remote.$mount(retryAndSwitchRemote).then((unmount) => { unmountRemote = unmount; }).catch((error) => {
          const message = String(error?.message ?? error);
          // A second apply in one page (HMR) trips the registry's unique-owner rule
          // while the first namespace still answers.
          if (!/already registered/i.test(message)) {
            mountFailure = error;
            console.warn('[retry-and-switch] Remote mount failed:', error);
          }
        });
        const namespaceReady = ctx.inject(['remote.retryAndSwitch'], (c) => {
          namespaceCtx = c;
          c.effect(() => () => { if (namespaceCtx === c) namespaceCtx = undefined; });
        });
        async function withNamespace(run) {
          await mount;
          if (mountFailure !== null) throw mountFailure;
          if (namespaceCtx === undefined) {
            await Promise.race([
              Promise.resolve(namespaceReady),
              new Promise((resolve) => setTimeout(resolve, 3000)),
            ]);
          }
          if (namespaceCtx === undefined) throw new Error('Remote namespace "remote.retryAndSwitch" never became available');
          return run(namespaceCtx.remote.retryAndSwitch);
        }
        // Own the mount for the plugin's lifetime so an HMR remount withdraws the
        // namespace; a mount failure is reported by the header control instead of
        // taking the whole Client entry down.
        ctx.effect(() => async () => { if (unmountRemote !== null) await unmountRemote(); }, 'retry-and-switch: remote mount');
        ctx.effect(() => ctx.locale.register(NS, {
          en: { label: 'Auto-retry', enabled: 'On', disabled: 'Off', yes: 'On', no: 'Off', close: 'Close', dismiss: 'Dismiss', loading: 'Loading…', failed: 'Failed', toggle: 'Enable or disable automatic retries for this session', retryRead: 'Could not load retry and switch settings', reload: 'Retry loading', interval: 'Wait', limit: 'Max', infinite: '∞', pool: 'Model pool', poolOrder: 'checked models are tried in order', refreshModels: 'Refresh model catalog', thinking: 'Thinking strength for this model', default: 'Default', thinkingUnavailable: 'No effort option', noModels: 'No models available' },
          zh: { label: '自动重试', enabled: '已开启', disabled: '已关闭', yes: '开', no: '关', close: '关闭', dismiss: '关闭通知', loading: '读取中…', failed: '失败', toggle: '开启或关闭此会话的自动重试', retryRead: '读取恢复设置失败', reload: '重试读取', interval: '间隔', limit: '上限', infinite: '无限', pool: '模型池', poolOrder: '按勾选顺序轮换', refreshModels: '刷新模型列表', thinking: '该模型的思考强度', default: '默认', thinkingUnavailable: '无强度选项', noModels: '暂无可用模型' }
        }));
        // Keep this control in the header utilities rail, outside the flexible title
        // cluster. Breadcrumbs and the subagent switcher may grow/shrink while a
        // worker runs; a utility action stays anchored at the far right.
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'retry-and-switch.retry-toast', locale: NS,
          inject: () => ({ hooks: retryToastHooks, dismiss: dismissRetryToast }),
        }, RetryStatusToast));
        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities', id: 'retry-and-switch-controls', order: 35, locale: NS,
          inject: () => ({
            readState: (sessionId) => withNamespace(async (ns) => {
              const result = await ns.get(sessionId);
              if (!result.ok) throw new Error(`${result.error?.code ?? 'remote'}: ${result.error?.message ?? 'status remote failed'}`);
              return result.value;
            }),
            setState: (sessionId, settings) => withNamespace(async (ns) => {
              const result = await ns.set(sessionId, settings);
              if (!result.ok) throw new Error(`${result.error?.code ?? 'remote'}: ${result.error?.message ?? 'update failed'}`);
              return result.value;
            }),
            readCatalog: () => withNamespace(async (ns) => {
              const result = await ns.catalog();
              if (!result.ok) throw new Error(`${result.error?.code ?? 'remote'}: ${result.error?.message ?? 'model catalog remote failed'}`);
              return result.value;
            }),
            readRetryStatus: (sessionId, after) => withNamespace(async (ns) => {
              const result = await ns.retryStatus(sessionId, after);
              if (!result.ok) throw new Error(`${result.error?.code ?? 'remote'}: ${result.error?.message ?? 'retry status remote failed'}`);
              return result.value;
            }),
            subscribeCatalog: (listener) => ctx.remote.$on('llm/adapters-updated', listener),
            subscribeSettings: (listener) => ctx.remote.$on('settings/document-updated', listener),
            subscribeCredentials: (listener) => ctx.remote.$on('credentials/record-updated', listener),
            subscribeCredentialRef: (listener) => ctx.remote.$on('credentials/reference-updated', listener),
          }),
        }, RetryAndSwitchControls));
      },
    };
  },
});
