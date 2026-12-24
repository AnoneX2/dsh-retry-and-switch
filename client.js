window.__ModuleLoader__.load({
  id: 'dsh-retry-and-switch',
  factory(require) {
    const React = require('react');
    const ReactDOM = require('react-dom');
    const h = React.createElement;
    const { useEffect, useMemo, useRef, useState } = React;
    const NS = 'retryAndSwitch';
    const PANEL_ID = 'retry-and-switch';

    let retryToastState = null;
    let retryToastSeq = 0;
    const retryToastQueue = [];
    const retryToastListeners = new Set();
    const retryToastSeen = new Set();
    function publishRetryToast(text, sessionId = null, eventKey = null) {
      if (eventKey) {
        if (retryToastSeen.has(eventKey)) return;
        retryToastSeen.add(eventKey);
        if (retryToastSeen.size > 200) {
          const oldest = retryToastSeen.values().next().value;
          if (oldest !== undefined) retryToastSeen.delete(oldest);
        }
      }
      retryToastQueue.push({ text, sessionId });
      if (retryToastState !== null) return;
      const next = retryToastQueue.shift();
      retryToastState = { text: next.text, sessionId: next.sessionId, seq: ++retryToastSeq };
      for (const listener of retryToastListeners) listener();
    }
    function dismissRetryToast() {
      if (retryToastQueue.length) {
        const next = retryToastQueue.shift();
        retryToastState = { text: next.text, sessionId: next.sessionId, seq: ++retryToastSeq };
      } else {
        retryToastState = null;
      }
      for (const listener of retryToastListeners) listener();
    }
    const retryToastHooks = { toast: {
      getSnapshot: () => retryToastState,
      subscribe(listener) {
        retryToastListeners.add(listener);
        return () => retryToastListeners.delete(listener);
      },
    } };

    let historyFocusState = { sessionId: null, seq: 0 };
    const historyFocusListeners = new Set();
    function setHistoryFocus(sessionId) {
      historyFocusState = { sessionId: sessionId || null, seq: historyFocusState.seq + 1 };
      for (const listener of historyFocusListeners) listener();
    }
    const historyFocusHooks = { focus: {
      getSnapshot: () => historyFocusState,
      subscribe(listener) {
        historyFocusListeners.add(listener);
        return () => historyFocusListeners.delete(listener);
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
    const NULLABLE_SESSION_ID_CODEC = codec('dsh-retry-and-switch#NullableSessionId', 'Target session id or null for all sessions.');
    const SETTINGS_CODEC = codec('dsh-retry-and-switch#RetryAndSwitchSettings', 'Per-session retry and switch settings.');
    const CATALOG_CODEC = codec('dsh-retry-and-switch#ModelCatalog', 'Provider groups with their models and reasoning strengths.');
    const CURSOR_CODEC = codec('dsh-retry-and-switch#RetryStatusCursor', 'Last observed retry notification sequence.');
    const RETRY_STATUS_CODEC = codec('dsh-retry-and-switch#RetryStatus', 'Transient session-scoped retry notifications.');
    const HISTORY_FILTER_CODEC = codec('dsh-retry-and-switch#RetryHistoryFilter', 'Optional filters for querying retry history.');
    const HISTORY_RESULT_CODEC = codec('dsh-retry-and-switch#RetryHistoryResult', 'Persisted retry and model-switch history entries and summary counts.');
    const CLEAR_HISTORY_RESULT_CODEC = codec('dsh-retry-and-switch#ClearHistoryResult', 'Result of clearing stored retry history.');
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
        directDescriptor('history', 'Read persisted retry and model-switch history records.', [['filter', HISTORY_FILTER_CODEC]], HISTORY_RESULT_CODEC),
        directDescriptor('clearHistory', 'Clear persisted retry history for one session or all sessions.', [['sessionId', NULLABLE_SESSION_ID_CODEC]], CLEAR_HISTORY_RESULT_CODEC),
      ],
    };

    // The Host returns provider groups directly; older UI code expected `{ groups }`.
    function catalogGroups(catalog) {
      if (Array.isArray(catalog)) return catalog;
      return Array.isArray(catalog?.groups) ? catalog.groups : [];
    }

    function readColorScheme() {
      return typeof document !== 'undefined' && document.body?.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light';
    }

    function useColorScheme() {
      const [scheme, setScheme] = useState(readColorScheme);
      useEffect(() => {
        if (typeof document === 'undefined' || !document.body || typeof MutationObserver === 'undefined') return undefined;
        const update = () => setScheme(readColorScheme());
        update();
        const observer = new MutationObserver(update);
        observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] });
        return () => observer.disconnect();
      }, []);
      return scheme;
    }

    function useNarrowViewport(breakpoint = 720) {
      const [isNarrow, setIsNarrow] = useState(() => {
        if (typeof window === 'undefined') return false;
        // Touch-capable desktop browsers may report coarse pointers/maxTouchPoints.
        // Use the actual available layout width for the sheet breakpoint so a wide
        // desktop does not open a viewport-sized bottom sheet.
        return window.innerWidth <= breakpoint;
      });
      useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const media = window.matchMedia(`(max-width: ${breakpoint}px)`);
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
      }, [breakpoint]);
      return isNarrow;
    }

    function pad2(n) { return String(n).padStart(2, '0'); }
    function formatDateTime(ts) {
      if (!Number.isFinite(ts) || ts <= 0) return '-';
      const d = new Date(ts);
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
    }
    function formatTimeOnly(ts) {
      if (!Number.isFinite(ts) || ts <= 0) return '-';
      const d = new Date(ts);
      return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
    }
    function formatDuration(ms) {
      if (!Number.isFinite(ms) || ms <= 0) return '0ms';
      if (ms < 1000) return `${ms}ms`;
      const sec = ms / 1000;
      return `${Number.isInteger(sec) ? sec : sec.toFixed(1)}s`;
    }
    function formatRelativeTime(ts, now, t) {
      if (!Number.isFinite(ts) || ts <= 0) return '';
      const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
      if (diffSec < 15) return t('justNow');
      if (diffSec < 60) return `${diffSec}${t('secAgo')}`;
      const diffMin = Math.floor(diffSec / 60);
      if (diffMin < 60) return `${diffMin}${t('minAgo')}`;
      const diffHr = Math.floor(diffMin / 60);
      if (diffHr < 24) return `${diffHr}${t('hrAgo')}`;
      const diffDay = Math.floor(diffHr / 24);
      return `${diffDay}${t('dayAgo')}`;
    }
    function shortSessionId(id) {
      if (!id) return '';
      return id.length > 18 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id;
    }

    function RetryGlyph({ size = 18 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M20 7v5h-5M4 17v-5h5', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('path', { d: 'M5.6 9A7 7 0 0 1 18 6l2 2M4 16l2 2a7 7 0 0 0 12.4-3', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      );
    }

    function RetryHistoryPanelIcon({ size }) {
      return h(RetryGlyph, { size: size || 16 });
    }

    function RetryStatusToast({ useToast, dismiss, openHistory, t }) {
      const toast = useToast((current) => current);
      const colorScheme = useColorScheme();
      const dark = colorScheme === 'dark';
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
          maxWidth: 'min(480px, calc(100vw - 32px))', boxSizing: 'border-box',
          padding: '11px 14px', borderRadius: 10,
          display: 'flex', alignItems: 'center', gap: 10,
          color: `var(--dsw-alias-label-primary, ${dark ? '#f1f3f5' : '#20232a'})`,
          background: `var(--dsw-alias-bg-layer-1, ${dark ? '#202124' : '#ffffff'})`,
          border: `1px solid var(--dsw-alias-border-l1, ${dark ? '#3a3d44' : '#d9dce1'})`,
          boxShadow: 'var(--dsw-elevation-prominent, 0 8px 28px #0005)',
          fontSize: 13, lineHeight: '19px',
        },
      },
        h('span', { style: { flex: '1 1 auto', minWidth: 0 } }, toast.text),
        openHistory ? h('button', {
          type: 'button',
          onClick: () => {
            openHistory(toast.sessionId ?? null);
            dismiss();
          },
          style: {
            flex: '0 0 auto',
            border: '1px solid var(--dsw-alias-border-l2, #d9dce1)',
            borderRadius: 6, padding: '3px 8px',
            background: 'transparent', color: 'inherit',
            font: 'inherit', fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
          },
        }, t('viewHistory')) : null,
        h('button', {
          type: 'button', onClick: dismiss, 'aria-label': t('dismiss'),
          style: { flex: '0 0 auto', border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 16, lineHeight: 1 },
        }, '×'),
      );
    }

    const MODEL_PALETTE_DARK = [
      { dot: '#818cf8', border: 'rgba(129, 140, 248, 0.42)', bg: 'rgba(99, 102, 241, 0.14)' },  // indigo
      { dot: '#34d399', border: 'rgba(52, 211, 153, 0.42)', bg: 'rgba(16, 185, 129, 0.13)' },   // emerald
      { dot: '#fbbf24', border: 'rgba(251, 191, 36, 0.42)', bg: 'rgba(245, 158, 11, 0.13)' },   // amber
      { dot: '#38bdf8', border: 'rgba(56, 189, 248, 0.42)', bg: 'rgba(14, 165, 233, 0.13)' },   // sky
      { dot: '#fb7185', border: 'rgba(251, 113, 133, 0.42)', bg: 'rgba(244, 63, 94, 0.13)' },   // rose
      { dot: '#c084fc', border: 'rgba(192, 132, 252, 0.42)', bg: 'rgba(168, 85, 247, 0.13)' },  // purple
      { dot: '#fb923c', border: 'rgba(251, 146, 60, 0.42)', bg: 'rgba(249, 115, 22, 0.13)' },   // orange
      { dot: '#2dd4bf', border: 'rgba(45, 212, 191, 0.42)', bg: 'rgba(20, 184, 166, 0.13)' },   // teal
      { dot: '#f472b6', border: 'rgba(244, 114, 182, 0.42)', bg: 'rgba(236, 72, 153, 0.13)' },  // pink
      { dot: '#a3e635', border: 'rgba(163, 230, 53, 0.40)', bg: 'rgba(132, 204, 22, 0.12)' },   // lime
    ];
    const MODEL_PALETTE_LIGHT = [
      { dot: '#4f46e5', border: 'rgba(79, 70, 229, 0.30)', bg: 'rgba(79, 70, 229, 0.08)' },
      { dot: '#059669', border: 'rgba(5, 150, 105, 0.30)', bg: 'rgba(5, 150, 105, 0.08)' },
      { dot: '#d97706', border: 'rgba(217, 119, 6, 0.30)', bg: 'rgba(217, 119, 6, 0.08)' },
      { dot: '#0284c7', border: 'rgba(2, 132, 199, 0.30)', bg: 'rgba(2, 132, 199, 0.08)' },
      { dot: '#e11d48', border: 'rgba(225, 29, 72, 0.28)', bg: 'rgba(225, 29, 72, 0.07)' },
      { dot: '#9333ea', border: 'rgba(147, 51, 234, 0.28)', bg: 'rgba(147, 51, 234, 0.07)' },
      { dot: '#ea580c', border: 'rgba(234, 88, 12, 0.28)', bg: 'rgba(234, 88, 12, 0.07)' },
      { dot: '#0d9488', border: 'rgba(13, 148, 136, 0.28)', bg: 'rgba(13, 148, 136, 0.07)' },
      { dot: '#db2777', border: 'rgba(219, 39, 119, 0.28)', bg: 'rgba(219, 39, 119, 0.07)' },
      { dot: '#65a30d', border: 'rgba(101, 163, 13, 0.28)', bg: 'rgba(101, 163, 13, 0.07)' },
    ];
    function modelIdentityKey(route) {
      return `${route?.provider ?? ''}/${route?.model ?? ''}`;
    }
    function hashString(str) {
      let hash = 2166136261;
      for (let i = 0; i < str.length; i++) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      return hash >>> 0;
    }
    const stickyModelSlots = new Map();
    const stickyUsedSlots = new Set();
    function buildModelColorMap(entries) {
      const uniqueKeys = new Set();
      for (const entry of entries) {
        if (entry?.from?.model) uniqueKeys.add(modelIdentityKey(entry.from));
        if (entry?.to?.model) uniqueKeys.add(modelIdentityKey(entry.to));
      }
      const sorted = [...uniqueKeys].sort();
      const size = MODEL_PALETTE_DARK.length;
      for (const key of sorted) {
        if (stickyModelSlots.has(key)) continue;
        let slot = hashString(key) % size;
        if (stickyUsedSlots.size < size) {
          while (stickyUsedSlots.has(slot)) slot = (slot + 1) % size;
          stickyUsedSlots.add(slot);
        }
        stickyModelSlots.set(key, slot);
      }
      const map = new Map();
      for (const key of sorted) map.set(key, stickyModelSlots.get(key));
      return map;
    }

    function RoutePill({ route, role = 'target', highlightEffort = false, colorMap, colorScheme, t }) {
      const dark = colorScheme === 'dark';
      const palette = dark ? MODEL_PALETTE_DARK : MODEL_PALETTE_LIGHT;
      const key = modelIdentityKey(route);
      const slot = colorMap?.get(key) ?? (hashString(key) % palette.length);
      const tone = palette[slot];
      const isSource = role === 'source';
      const effortBg = highlightEffort
        ? tone.border
        : (dark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.07)');
      const providerText = route?.provider ? `${route.provider} / ` : '';
      const modelText = route?.model || t('unknownModel');
      const effortText = route?.reasoningEffort || t('default');
      return h('span', {
        style: {
          display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 8,
          padding: '5px 12px', borderRadius: 9,
          background: isSource ? (dark ? 'rgba(255, 255, 255, 0.035)' : 'rgba(15, 23, 42, 0.03)') : tone.bg,
          border: `1px solid ${isSource ? (dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 23, 42, 0.12)') : tone.border}`,
          opacity: isSource ? 0.82 : 1,
          fontSize: 14, lineHeight: '20px', maxWidth: '100%', boxSizing: 'border-box',
        },
      },
        h('span', {
          'aria-hidden': true,
          style: {
            width: 8, height: 8, borderRadius: '50%', flexShrink: 0,
            background: tone.dot,
          },
        }),
        h('span', { style: { fontWeight: isSource ? 450 : 600, overflowWrap: 'anywhere' } },
          providerText ? h('span', { style: { opacity: 0.68, fontWeight: 400 } }, providerText) : null,
          modelText,
        ),
        h('span', {
          style: {
            fontSize: 12.5, padding: '1px 8px', borderRadius: 999,
            background: effortBg,
            fontWeight: highlightEffort ? 650 : 400,
            opacity: highlightEffort ? 1 : 0.9,
            whiteSpace: 'nowrap',
          },
        }, effortText),
      );
    }

    function HistoryEntryCard({ entry, sessionTitle, modelColorMap, canOpenSession, onOpenSession, onFilterSession, isFilteredToSession, colorScheme, now, t }) {
      const [expandedMessage, setExpandedMessage] = useState(false);
      const dark = colorScheme === 'dark';
      const fallbackText = dark ? '#f1f3f5' : '#20232a';
      const fallbackMuted = dark ? '#b7bcc4' : '#5b6270';
      const fallbackTertiary = dark ? '#9299a3' : '#727985';
      const fallbackSurface = dark ? '#202124' : '#ffffff';
      const fallbackBorder = dark ? '#3a3d44' : '#e2e6ec';

      const kindStyle = entry.kind === 'switch'
        ? {
            label: t('kindSwitch'),
            bg: dark ? 'rgba(99, 102, 241, 0.22)' : 'rgba(79, 70, 229, 0.11)',
            color: dark ? '#a5b4fc' : '#4338ca',
            border: dark ? 'rgba(129, 140, 248, 0.4)' : 'rgba(79, 70, 229, 0.25)',
          }
        : entry.kind === 'exhausted'
          ? {
              label: t('kindExhausted'),
              bg: dark ? 'rgba(239, 68, 68, 0.20)' : 'rgba(220, 38, 38, 0.10)',
              color: dark ? '#fca5a5' : '#b91c1c',
              border: dark ? 'rgba(248, 113, 113, 0.38)' : 'rgba(220, 38, 38, 0.24)',
            }
          : {
              label: t('kindRetry'),
              bg: dark ? 'rgba(245, 158, 11, 0.18)' : 'rgba(217, 119, 6, 0.11)',
              color: dark ? '#fcd34d' : '#b45309',
              border: dark ? 'rgba(251, 191, 36, 0.36)' : 'rgba(217, 119, 6, 0.25)',
            };

      const outcomeStyle = entry.outcome === 'succeeded'
        ? {
            label: `✓ ${t('outcomeSucceeded')}`,
            bg: dark ? 'rgba(34, 197, 94, 0.16)' : 'rgba(22, 163, 74, 0.10)',
            color: dark ? '#86efac' : '#15803d',
            border: dark ? 'rgba(74, 222, 128, 0.32)' : 'rgba(22, 163, 74, 0.24)',
          }
        : entry.outcome === 'failed'
          ? {
              label: `✕ ${entry.kind === 'switch' ? t('outcomeSwitchFailed') : t('outcomeRetryFailed')}`,
              bg: dark ? 'rgba(244, 63, 94, 0.12)' : 'rgba(225, 29, 72, 0.08)',
              color: dark ? '#fda4af' : '#be123c',
              border: dark ? 'rgba(251, 113, 133, 0.30)' : 'rgba(225, 29, 72, 0.22)',
            }
          : {
              label: `… ${t('outcomePending')}`,
              bg: dark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(100, 116, 139, 0.10)',
              color: dark ? '#cbd5e1' : '#475569',
              border: dark ? 'rgba(148, 163, 184, 0.26)' : 'rgba(100, 116, 139, 0.20)',
            };

      const failure = entry.failure ?? {};
      const rawMessage = failure.message || '';
      const isLongMessage = rawMessage.length > 240;
      const shownMessage = isLongMessage && !expandedMessage ? `${rawMessage.slice(0, 240)}…` : rawMessage;
      const hasErrorBox = Boolean(failure.code || failure.status !== undefined || rawMessage || failure.requestId);
      const showFailedAt = entry.failedAt && Math.abs(entry.at - entry.failedAt) >= 500;
      const failedModelName = entry.from?.model || t('unknownModel');
      const effortOnlySwitch = entry.kind === 'switch'
        && Boolean(entry.to)
        && (entry.from?.provider ?? '') === (entry.to?.provider ?? '')
        && (entry.from?.model ?? '') === (entry.to?.model ?? '')
        && (entry.from?.reasoningEffort ?? null) !== (entry.to?.reasoningEffort ?? null);

      return h('article', {
        style: {
          display: 'grid', gap: 12, padding: '16px 20px 12px', borderRadius: 14,
          background: `var(--dsw-alias-bg-layer-1, ${fallbackSurface})`,
          border: `1px solid var(--dsw-alias-border-l2, ${fallbackBorder})`,
          color: `var(--dsw-alias-label-primary, ${fallbackText})`,
          boxSizing: 'border-box', minWidth: 0,
        },
      },
        // Header row: event kind + attempt + wait + timestamp (clean, no duplicate failure pill)
        h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 } },
          h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, minWidth: 0 } },
            h('span', {
              style: {
                display: 'inline-flex', alignItems: 'center', padding: '3px 10px', borderRadius: 999,
                fontSize: 13, fontWeight: 600, background: kindStyle.bg, color: kindStyle.color,
                border: `1px solid ${kindStyle.border}`,
              },
            }, kindStyle.label),
            h('span', { style: { fontSize: 15, fontWeight: 600 } },
              entry.kind === 'exhausted'
                ? `${t('exhaustedAfter')} ${entry.retry}${t('exhaustedSuffix')}`
                : `${t('attemptPrefix')}${entry.retry}${t('attemptSuffix')}`,
            ),
            entry.waitMs > 0 ? h('span', {
              style: { fontSize: 13, color: `var(--dsw-alias-label-tertiary, ${fallbackTertiary})` },
            }, `· ${t('waited')} ${formatDuration(entry.waitMs)}`) : null,
          ),
          h('div', {
            title: showFailedAt
              ? `${t('failedAt')}: ${formatDateTime(entry.failedAt)}\n${t('retriedAt')}: ${formatDateTime(entry.at)}`
              : formatDateTime(entry.at),
            style: {
              display: 'inline-flex', alignItems: 'center', gap: 10,
              fontSize: 14, color: `var(--dsw-alias-label-secondary, ${fallbackMuted})`,
              fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap',
            },
          },
            h('span', null, formatDateTime(entry.at)),
            h('span', { style: { fontSize: 13, color: `var(--dsw-alias-label-tertiary, ${fallbackTertiary})` } },
              formatRelativeTime(entry.at, now, t),
            ),
          ),
        ),

        // Step 1: Cause (what failed and triggered this retry/switch) — left-accented quote stripe
        hasErrorBox ? h('div', {
          style: {
            display: 'grid', gap: 7,
            padding: '10px 14px',
            borderRadius: '0 8px 8px 0',
            borderLeft: `3px solid ${dark ? '#f87171' : '#dc2626'}`,
            background: dark ? 'rgba(239, 68, 68, 0.06)' : 'rgba(220, 38, 38, 0.035)',
            minWidth: 0,
          },
        },
          h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 13 } },
            h('span', { style: { fontWeight: 600, color: dark ? '#fca5a5' : '#b91c1c' } }, t('stepCause')),
            h('span', { style: { color: `var(--dsw-alias-label-secondary, ${fallbackMuted})`, fontWeight: 500 } }, failedModelName),
            failure.code ? h('code', {
              style: {
                padding: '2px 8px', borderRadius: 6, fontSize: 12.5, fontWeight: 600,
                background: dark ? 'rgba(239, 68, 68, 0.20)' : 'rgba(220, 38, 38, 0.10)',
                color: dark ? '#fecaca' : '#991b1b',
              },
            }, failure.code) : null,
            failure.status !== undefined ? h('code', {
              style: {
                padding: '2px 8px', borderRadius: 6, fontSize: 12.5,
                background: dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.07)',
                color: `var(--dsw-alias-label-primary, ${fallbackText})`,
              },
            }, `HTTP ${failure.status}`) : null,
            showFailedAt ? h('span', { style: { color: `var(--dsw-alias-label-tertiary, ${fallbackTertiary})` } },
              `${t('failedAt')} ${formatTimeOnly(entry.failedAt)}`,
            ) : null,
            failure.providerRetryAfterMs !== undefined ? h('span', { style: { color: `var(--dsw-alias-label-tertiary, ${fallbackTertiary})` } },
              `Retry-After ${formatDuration(failure.providerRetryAfterMs)}`,
            ) : null,
            failure.requestId ? h('code', {
              style: {
                fontSize: 12, color: `var(--dsw-alias-label-tertiary, ${fallbackTertiary})`,
                overflowWrap: 'anywhere',
              },
            }, `req: ${failure.requestId}`) : null,
          ),
          rawMessage ? h('div', {
            style: {
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
              fontSize: 13.5, lineHeight: '21px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
              color: `var(--dsw-alias-label-secondary, ${fallbackMuted})`,
            },
          },
            shownMessage,
            isLongMessage ? h('button', {
              type: 'button',
              onClick: () => setExpandedMessage((open) => !open),
              style: {
                marginLeft: 10, border: 0, background: 'transparent',
                color: dark ? '#93c5fd' : '#2563eb', cursor: 'pointer',
                font: 'inherit', fontSize: 13, textDecoration: 'underline', padding: 0,
              },
            }, expandedMessage ? t('showLess') : t('showMore')) : null,
          ) : null,
        ) : null,

        // Route transition & outcome row (no redundant label duplicating header badge)
        h('div', {
          style: {
            display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10,
            padding: '10px 14px', borderRadius: 10,
            background: dark ? 'rgba(255, 255, 255, 0.03)' : 'rgba(15, 23, 42, 0.03)',
            border: `1px solid ${dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.08)'}`,
          },
        },
          h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, minWidth: 0 } },
            entry.kind === 'switch' && entry.to ? h(React.Fragment, null,
              h(RoutePill, { route: entry.from, role: 'source', colorMap: modelColorMap, colorScheme, t }),
              h('span', { 'aria-hidden': true, style: { fontSize: 16, fontWeight: 700, color: `var(--dsw-alias-label-secondary, ${fallbackMuted})` } }, '→'),
              h(RoutePill, { route: entry.to, role: 'target', highlightEffort: effortOnlySwitch, colorMap: modelColorMap, colorScheme, t }),
            ) : entry.kind === 'exhausted' ? h(React.Fragment, null,
              h(RoutePill, { route: entry.from, role: 'source', colorMap: modelColorMap, colorScheme, t }),
              h('span', { style: { fontSize: 13.5, color: dark ? '#fca5a5' : '#b91c1c' } }, t('exhaustedNote')),
            ) : h(React.Fragment, null,
              h(RoutePill, { route: entry.to ?? entry.from, role: 'target', colorMap: modelColorMap, colorScheme, t }),
              h('span', { style: { fontSize: 13, color: `var(--dsw-alias-label-tertiary, ${fallbackTertiary})` } }, t('sameRouteNote')),
            ),
          ),
          entry.kind !== 'exhausted' ? h('span', {
            style: {
              display: 'inline-flex', alignItems: 'center', padding: '3px 10px', borderRadius: 999,
              fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap',
              background: outcomeStyle.bg, color: outcomeStyle.color,
              border: `1px solid ${outcomeStyle.border}`,
            },
          }, outcomeStyle.label) : null,
        ),

        // Compact understated footer: session metadata & quick actions
        h('div', {
          style: {
            display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
            gap: 8, paddingTop: 2, fontSize: 12, lineHeight: '18px',
            color: `var(--dsw-alias-label-tertiary, ${fallbackTertiary})`,
          },
        },
          h('div', { style: { display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, minWidth: 0 } },
            h('span', { style: { opacity: 0.8 } }, `${t('sessionLabel')}:`),
            sessionTitle ? h('span', { style: { fontWeight: 500, color: `var(--dsw-alias-label-secondary, ${fallbackMuted})`, overflowWrap: 'anywhere' } }, sessionTitle) : null,
            h('code', {
              title: entry.sessionId,
              style: {
                padding: '0px 5px', borderRadius: 4, fontSize: 11.5, opacity: 0.85,
                background: dark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.045)',
              },
            }, shortSessionId(entry.sessionId)),
          ),
          h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
            h('button', {
              type: 'button',
              onClick: () => onFilterSession(isFilteredToSession ? '' : entry.sessionId),
              style: {
                border: `1px solid ${dark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.10)'}`,
                borderRadius: 6, padding: '2px 8px', background: 'transparent',
                color: `var(--dsw-alias-label-tertiary, ${fallbackTertiary})`,
                font: 'inherit', fontSize: 12, lineHeight: '18px', cursor: 'pointer',
              },
            }, isFilteredToSession ? t('showAllSessions') : t('filterThisSession')),
            canOpenSession ? h('button', {
              type: 'button',
              onClick: () => onOpenSession(entry.sessionId),
              style: {
                border: `1px solid ${dark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.14)'}`,
                borderRadius: 6, padding: '2px 8px', background: 'transparent',
                color: `var(--dsw-alias-label-secondary, ${fallbackMuted})`,
                font: 'inherit', fontSize: 12, lineHeight: '18px', fontWeight: 500, cursor: 'pointer',
              },
            }, t('openSession')) : null,
          ),
        ),
      );
    }

    function RetryHistoryPage({ t, useFocus, readHistory, clearHistory, readSessionTitles, openSession, canOpenSession }) {
      const focus = useFocus ? useFocus((current) => current) : { sessionId: null, seq: 0 };
      const colorScheme = useColorScheme();
      const isNarrow = useNarrowViewport(720);
      const dark = colorScheme === 'dark';

      const [sessionFilter, setSessionFilter] = useState(() => focus?.sessionId || '');
      const [kindFilter, setKindFilter] = useState('all');
      const [search, setSearch] = useState('');
      const [data, setData] = useState(null);
      const [loading, setLoading] = useState(true);
      const [refreshing, setRefreshing] = useState(false);
      const [error, setError] = useState(null);
      const [confirmClear, setConfirmClear] = useState(false);
      const [clearing, setClearing] = useState(false);
      const [now, setNow] = useState(() => Date.now());
      const [sessionTitles, setSessionTitles] = useState(() => readSessionTitles ? readSessionTitles() : new Map());
      const lastFocusSeqRef = useRef(focus?.seq ?? 0);
      const mountedRef = useRef(true);
      const requestIdRef = useRef(0);
      const activeQueryRef = useRef({ sessionId: sessionFilter || null, kind: kindFilter });
      activeQueryRef.current = { sessionId: sessionFilter || null, kind: kindFilter };

      useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
      }, []);

      useEffect(() => {
        if (!focus || focus.seq === lastFocusSeqRef.current) return;
        lastFocusSeqRef.current = focus.seq;
        setSessionFilter(focus.sessionId || '');
        setConfirmClear(false);
      }, [focus?.seq, focus?.sessionId]);

      async function runHistoryQuery({ sessionId = activeQueryRef.current.sessionId, kind = activeQueryRef.current.kind, showLoading = false, showRefreshing = false } = {}) {
        const reqId = ++requestIdRef.current;
        if (showLoading) setLoading(true);
        if (showRefreshing) setRefreshing(true);
        try {
          const result = await readHistory({ sessionId, kind, limit: 500 });
          if (!mountedRef.current || reqId !== requestIdRef.current) return;
          setData(result);
          setError(null);
          setNow(Date.now());
          if (readSessionTitles) setSessionTitles(readSessionTitles());
        } catch (reason) {
          if (!mountedRef.current || reqId !== requestIdRef.current) return;
          setError(reason instanceof Error ? reason.message : String(reason));
        } finally {
          if (mountedRef.current && reqId === requestIdRef.current) {
            setLoading(false);
            setRefreshing(false);
          }
        }
      }

      useEffect(() => {
        let polling = false;
        const targetSession = sessionFilter || null;
        const targetKind = kindFilter;
        void runHistoryQuery({ sessionId: targetSession, kind: targetKind, showLoading: data === null });
        const pollTimer = setInterval(async () => {
          if (polling || !mountedRef.current) return;
          polling = true;
          try {
            await runHistoryQuery({ sessionId: targetSession, kind: targetKind });
          } finally {
            polling = false;
          }
        }, 2500);
        const clockTimer = setInterval(() => {
          if (mountedRef.current) setNow(Date.now());
        }, 15000);
        return () => {
          clearInterval(pollTimer);
          clearInterval(clockTimer);
        };
      }, [sessionFilter, kindFilter]);

      async function handleClear() {
        if (clearing) return;
        const targetSession = sessionFilter || null;
        setClearing(true);
        try {
          await clearHistory(targetSession);
          if (!mountedRef.current) return;
          setConfirmClear(false);
          await runHistoryQuery({ showRefreshing: true });
        } catch (reason) {
          if (mountedRef.current) setError(reason instanceof Error ? reason.message : String(reason));
        } finally {
          if (mountedRef.current) setClearing(false);
        }
      }

      const summary = data?.summary ?? { total: 0, retry: 0, switch: 0, exhausted: 0, sessions: [] };
      const rawEntries = data?.entries ?? [];
      const modelColorMap = useMemo(() => buildModelColorMap(rawEntries), [rawEntries]);
      const selectedSessionSummary = sessionFilter
        ? summary.sessions.find((item) => item.sessionId === sessionFilter) ?? { count: 0, retry: 0, switch: 0, exhausted: 0 }
        : null;
      const activeCounts = selectedSessionSummary
        ? {
            total: selectedSessionSummary.count,
            switch: selectedSessionSummary.switch ?? 0,
            retry: selectedSessionSummary.retry ?? 0,
            exhausted: selectedSessionSummary.exhausted ?? 0,
          }
        : summary;
      const clearCount = activeCounts.total;
      const query = search.trim().toLowerCase();
      const visibleEntries = useMemo(() => {
        if (!query) return rawEntries;
        return rawEntries.filter((entry) => {
          const title = sessionTitles.get(entry.sessionId) || '';
          const haystack = [
            entry.sessionId,
            title,
            entry.kind,
            entry.outcome,
            entry.from?.provider,
            entry.from?.model,
            entry.from?.reasoningEffort,
            entry.to?.provider,
            entry.to?.model,
            entry.to?.reasoningEffort,
            entry.failure?.code,
            entry.failure?.message,
            entry.failure?.status !== undefined ? `http ${entry.failure.status}` : '',
            entry.failure?.requestId,
          ].filter(Boolean).join(' ').toLowerCase();
          return haystack.includes(query);
        });
      }, [rawEntries, query, sessionTitles]);

      const fallbackBg = dark ? '#18191c' : '#f7f8fa';
      const fallbackSurface = dark ? '#202124' : '#ffffff';
      const fallbackText = dark ? '#f1f3f5' : '#20232a';
      const fallbackMuted = dark ? '#b7bcc4' : '#5b6270';
      const fallbackTertiary = dark ? '#9299a3' : '#727985';
      const fallbackBorder = dark ? '#3a3d44' : '#dfe3ea';

      const kpis = [
        { key: 'all', label: t('statTotal'), value: activeCounts.total, accent: dark ? '#f1f3f5' : '#111827' },
        { key: 'switch', label: t('statSwitches'), value: activeCounts.switch, accent: dark ? '#a5b4fc' : '#4338ca' },
        { key: 'retry', label: t('statRetries'), value: activeCounts.retry, accent: dark ? '#fcd34d' : '#b45309' },
        { key: 'exhausted', label: t('statExhausted'), value: activeCounts.exhausted, accent: dark ? '#fca5a5' : '#b91c1c' },
      ];

      return h('div', {
        style: {
          height: '100%', width: '100%', overflowY: 'auto', boxSizing: 'border-box',
          background: `var(--dsw-alias-bg-layer-0, ${fallbackBg})`,
          color: `var(--dsw-alias-label-primary, ${fallbackText})`,
          colorScheme,
        },
      },
        h('div', {
          style: {
            maxWidth: 1280, margin: '0 auto',
            padding: isNarrow ? '18px 14px 36px' : '28px 36px 48px',
            display: 'grid', gap: 20, boxSizing: 'border-box',
          },
        },
          // Page header
          h('header', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 14 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', minWidth: 0 } },
              h('span', { style: { display: 'inline-flex', color: dark ? '#a5b4fc' : '#4338ca' } }, h(RetryGlyph, { size: 24 })),
              h('h1', { style: { margin: 0, fontSize: isNarrow ? 20 : 24, fontWeight: 650, lineHeight: '32px' } }, t('pageTitle')),
              h('span', {
                style: {
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  padding: '3px 10px', borderRadius: 999, fontSize: 13,
                  background: dark ? 'rgba(75, 155, 120, 0.16)' : 'rgba(75, 155, 120, 0.12)',
                  color: dark ? '#86efac' : '#15803d',
                },
              },
                h('span', { style: { width: 7, height: 7, borderRadius: '50%', background: 'currentColor' } }),
                refreshing ? t('refreshing') : t('live'),
              ),
            ),

            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
              h('button', {
                type: 'button',
                onClick: () => { void runHistoryQuery({ showRefreshing: true }); },
                disabled: refreshing,
                style: {
                  height: 38, padding: '0 16px', borderRadius: 9,
                  border: `1px solid var(--dsw-alias-border-l2, ${fallbackBorder})`,
                  background: `var(--dsw-alias-bg-layer-1, ${fallbackSurface})`,
                  color: 'inherit', font: 'inherit', fontSize: 14, fontWeight: 500,
                  cursor: refreshing ? 'wait' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: 7,
                },
              }, h(RetryGlyph, { size: 16 }), t('refresh')),

              clearCount > 0 ? (confirmClear ? h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 8 } },
                h('button', {
                  type: 'button',
                  disabled: clearing,
                  onClick: () => { void handleClear(); },
                  style: {
                    height: 38, padding: '0 16px', borderRadius: 9,
                    border: '1px solid rgba(220, 38, 38, 0.45)',
                    background: dark ? 'rgba(239, 68, 68, 0.22)' : 'rgba(220, 38, 38, 0.10)',
                    color: dark ? '#fca5a5' : '#b91c1c',
                    font: 'inherit', fontSize: 14, fontWeight: 600, cursor: clearing ? 'wait' : 'pointer',
                  },
                }, clearing ? t('clearing') : `${sessionFilter ? t('confirmClearSession') : t('confirmClearAll')} (${clearCount})`),
                h('button', {
                  type: 'button',
                  disabled: clearing,
                  onClick: () => setConfirmClear(false),
                  style: {
                    height: 38, padding: '0 14px', borderRadius: 9,
                    border: `1px solid var(--dsw-alias-border-l2, ${fallbackBorder})`,
                    background: 'transparent', color: `var(--dsw-alias-label-secondary, ${fallbackMuted})`,
                    font: 'inherit', fontSize: 14, cursor: 'pointer',
                  },
                }, t('cancel')),
              ) : h('button', {
                type: 'button',
                onClick: () => setConfirmClear(true),
                style: {
                  height: 38, padding: '0 16px', borderRadius: 9,
                  border: `1px solid var(--dsw-alias-border-l2, ${fallbackBorder})`,
                  background: `var(--dsw-alias-bg-layer-1, ${fallbackSurface})`,
                  color: `var(--dsw-alias-label-secondary, ${fallbackMuted})`,
                  font: 'inherit', fontSize: 14, cursor: 'pointer',
                },
              }, sessionFilter ? t('clearSessionHistory') : t('clearAllHistory'))) : null,
            ),
          ),

          // KPI summary filter cards (single source of truth for event-type filtering)
          h('section', {
            role: 'group',
            'aria-label': t('summaryAria'),
            style: {
              display: 'grid',
              gridTemplateColumns: isNarrow ? 'repeat(2, minmax(0, 1fr))' : 'repeat(4, minmax(0, 1fr))',
              gap: 14,
            },
          }, kpis.map((item) => {
            const active = kindFilter === item.key;
            return h('button', {
              key: item.key,
              type: 'button',
              'aria-pressed': active,
              onClick: () => setKindFilter(item.key),
              style: {
                textAlign: 'left', padding: '16px 20px', borderRadius: 12,
                background: active
                  ? (dark ? 'rgba(99, 102, 241, 0.14)' : 'rgba(79, 70, 229, 0.07)')
                  : `var(--dsw-alias-bg-layer-1, ${fallbackSurface})`,
                border: active
                  ? `1.5px solid ${dark ? '#818cf8' : '#4f46e5'}`
                  : `1px solid var(--dsw-alias-border-l2, ${fallbackBorder})`,
                color: 'inherit', cursor: 'pointer', display: 'grid', gap: 6,
                transition: 'border-color 120ms ease, background-color 120ms ease',
              },
            },
              h('span', {
                style: {
                  fontSize: 14,
                  fontWeight: active ? 600 : 400,
                  color: active
                    ? `var(--dsw-alias-label-primary, ${fallbackText})`
                    : `var(--dsw-alias-label-secondary, ${fallbackMuted})`,
                },
              }, item.label),
              h('strong', { style: { fontSize: 30, lineHeight: '36px', fontWeight: 700, color: item.accent, fontVariantNumeric: 'tabular-nums' } }, String(item.value)),
            );
          })),

          // Filter toolbar: session picker + search input
          h('section', {
            style: {
              display: 'grid',
              gridTemplateColumns: isNarrow ? '1fr' : 'minmax(260px, 380px) minmax(240px, 1fr)',
              gap: 12, alignItems: 'center',
            },
          },
            h('select', {
              'aria-label': t('sessionFilter'),
              value: sessionFilter,
              onChange: (event) => { setSessionFilter(event.target.value); setConfirmClear(false); },
              style: {
                height: 40, padding: '0 12px', borderRadius: 9, width: '100%', boxSizing: 'border-box',
                background: `var(--dsw-alias-bg-layer-1, ${fallbackSurface})`,
                color: `var(--dsw-alias-label-primary, ${fallbackText})`,
                border: `1px solid var(--dsw-alias-border-l2, ${fallbackBorder})`,
                font: 'inherit', fontSize: 14, colorScheme,
              },
            },
              h('option', { value: '' }, `${t('allSessions')} (${summary.total})`),
              summary.sessions.map((item) => {
                const title = sessionTitles.get(item.sessionId);
                const label = title ? `${title} · ${shortSessionId(item.sessionId)}` : item.sessionId;
                return h('option', { key: item.sessionId, value: item.sessionId }, `${label} (${item.count})`);
              }),
              sessionFilter && !summary.sessions.some((item) => item.sessionId === sessionFilter)
                ? h('option', { value: sessionFilter }, `${sessionTitles.get(sessionFilter) || sessionFilter} (0)`)
                : null,
            ),

            h('input', {
              type: 'search',
              value: search,
              onChange: (event) => setSearch(event.target.value),
              placeholder: t('searchPlaceholder'),
              'aria-label': t('searchPlaceholder'),
              style: {
                height: 40, padding: '0 14px', borderRadius: 9, width: '100%', boxSizing: 'border-box',
                background: `var(--dsw-alias-bg-layer-1, ${fallbackSurface})`,
                color: `var(--dsw-alias-label-primary, ${fallbackText})`,
                border: `1px solid var(--dsw-alias-border-l2, ${fallbackBorder})`,
                font: 'inherit', fontSize: 14, colorScheme,
              },
            }),
          ),

          // Error banner
          error ? h('div', {
            role: 'alert',
            style: {
              padding: '14px 16px', borderRadius: 11, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
              background: dark ? 'rgba(239, 68, 68, 0.14)' : 'rgba(220, 38, 38, 0.08)',
              border: `1px solid ${dark ? 'rgba(248, 113, 113, 0.35)' : 'rgba(220, 38, 38, 0.25)'}`,
              color: dark ? '#fecaca' : '#991b1b', fontSize: 14,
            },
          },
            h('span', { style: { overflowWrap: 'anywhere' } }, error),
            h('button', {
              type: 'button',
              onClick: () => { void runHistoryQuery({ showLoading: true }); },
              style: {
                border: '1px solid currentColor', borderRadius: 7, padding: '5px 12px',
                background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 13, cursor: 'pointer', flex: '0 0 auto',
              },
            }, t('reload')),
          ) : null,

          // History list or empty / loading states
          loading && data === null ? h('div', {
            style: {
              padding: '56px 24px', textAlign: 'center', borderRadius: 14,
              background: `var(--dsw-alias-bg-layer-1, ${fallbackSurface})`,
              border: `1px solid var(--dsw-alias-border-l2, ${fallbackBorder})`,
              color: `var(--dsw-alias-label-tertiary, ${fallbackTertiary})`, fontSize: 15,
            },
          }, t('loading')) : visibleEntries.length === 0 ? h('div', {
            style: {
              padding: '56px 28px', textAlign: 'center', borderRadius: 14, display: 'grid', gap: 10, justifyItems: 'center',
              background: `var(--dsw-alias-bg-layer-1, ${fallbackSurface})`,
              border: `1px dashed var(--dsw-alias-border-l2, ${fallbackBorder})`,
              color: `var(--dsw-alias-label-secondary, ${fallbackMuted})`,
            },
          },
            h('span', { style: { opacity: 0.6 } }, h(RetryGlyph, { size: 32 })),
            h('strong', { style: { fontSize: 16, color: `var(--dsw-alias-label-primary, ${fallbackText})` } },
              summary.total === 0 ? t('emptyTitle') : t('noMatchesTitle'),
            ),
            h('span', { style: { fontSize: 14, maxWidth: 520, lineHeight: '22px', color: `var(--dsw-alias-label-tertiary, ${fallbackTertiary})` } },
              summary.total === 0 ? t('emptyHint') : t('noMatchesHint'),
            ),
            summary.total > 0 && (sessionFilter || kindFilter !== 'all' || query) ? h('button', {
              type: 'button',
              onClick: () => { setSessionFilter(''); setKindFilter('all'); setSearch(''); },
              style: {
                marginTop: 8, height: 36, padding: '0 16px', borderRadius: 9,
                border: `1px solid var(--dsw-alias-border-l2, ${fallbackBorder})`,
                background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 14, cursor: 'pointer',
              },
            }, t('resetFilters')) : null,
          ) : h('div', { style: { display: 'grid', gap: 14 } },
            h('div', { style: { fontSize: 13.5, color: `var(--dsw-alias-label-tertiary, ${fallbackTertiary})` } },
              `${t('showingPrefix')} ${visibleEntries.length} ${t('showingSuffix')}`,
            ),
            visibleEntries.map((entry) => h(HistoryEntryCard, {
              key: entry.id,
              entry,
              sessionTitle: sessionTitles.get(entry.sessionId) || '',
              modelColorMap,
              canOpenSession: Boolean(openSession && (!canOpenSession || canOpenSession())),
              onOpenSession: openSession,
              onFilterSession: (nextId) => { setSessionFilter(nextId); setConfirmClear(false); },
              isFilteredToSession: sessionFilter === entry.sessionId,
              colorScheme,
              now,
              t,
            })),
          ),
        ),
      );
    }

    function RetryAndSwitchControls({ sessionId, variant = 'header', t, readState, setState, readCatalog, readRetryStatus, openHistory, subscribeCatalog, subscribeSettings, subscribeCredentials, subscribeCredentialRef }) {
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
      const triggerRef = useRef(null);
      const popoverRef = useRef(null);
      const wasExpandedRef = useRef(false);
      const confirmedRef = useRef(null);
      const retryCursorRef = useRef({ sessionId: null, seq: 0, ready: false });
      const isHero = variant === 'hero';
      const isModal = isNarrow || isHero;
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
        if (!sessionId) return;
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
        if (!sessionId) return;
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
        if (expanded) {
          wasExpandedRef.current = true;
          let rafId = null;
          const focusDialog = () => {
            rafId = null;
            const dialog = popoverRef.current;
            if (!dialog) return;
            const focusable = dialog.querySelector('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])');
            if (focusable && typeof focusable.focus === 'function') focusable.focus();
            else if (typeof dialog.focus === 'function') dialog.focus();
          };
          if (typeof requestAnimationFrame === 'function') rafId = requestAnimationFrame(focusDialog);
          else focusDialog();
          return () => {
            if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
          };
        } else if (wasExpandedRef.current) {
          wasExpandedRef.current = false;
          triggerRef.current?.focus?.();
        }
        return undefined;
      }, [expanded]);

      useEffect(() => {
        if (!expanded) return undefined;
        let refreshTimer;
        const refreshCatalog = () => {
          clearTimeout(refreshTimer);
          refreshTimer = setTimeout(syncCatalog, 120);
        };
        const interval = setInterval(syncCatalog, 15000);
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            setExpanded(false);
            return;
          }
          if (isModal && event.key === 'Tab' && popoverRef.current) {
            const nodes = [...popoverRef.current.querySelectorAll(
              'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
            )];
            if (nodes.length === 0) {
              event.preventDefault();
              popoverRef.current.focus?.();
              return;
            }
            const first = nodes[0];
            const last = nodes[nodes.length - 1];
            const active = document.activeElement;
            if (event.shiftKey) {
              if (active === first || !popoverRef.current.contains(active)) {
                event.preventDefault();
                last.focus?.();
              }
            } else if (active === last || !popoverRef.current.contains(active)) {
              event.preventDefault();
              first.focus?.();
            }
          }
        };
        const closeOutside = (event) => {
          if (!rootRef.current?.contains(event.target) && !popoverRef.current?.contains(event.target)) setExpanded(false);
        };
        const unlistenCatalog = subscribeCatalog(refreshCatalog);
        const unlistenSettings = subscribeSettings(refreshCatalog);
        const unlistenCredentials = subscribeCredentials(refreshCatalog);
        const unlistenCredentialRef = subscribeCredentialRef(refreshCatalog);
        document.addEventListener('keydown', onKeyDown);
        if (!isModal) document.addEventListener('pointerdown', closeOutside);
        return () => {
          clearTimeout(refreshTimer);
          clearInterval(interval);
          unlistenCatalog();
          unlistenSettings();
          unlistenCredentials();
          unlistenCredentialRef();
          document.removeEventListener('keydown', onKeyDown);
          document.removeEventListener('pointerdown', closeOutside);
        };
      }, [expanded, isModal, sessionId, readCatalog]);

      useEffect(() => {
        if (!sessionId) {
          setStateLocal(null);
          setGroups([]);
          setError(null);
          return undefined;
        }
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
            for (const event of visible) publishRetryToast(event.text, sessionId, `${sessionId}:${event.seq}`);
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
      const colorScheme = useColorScheme();
      if (!sessionId) return null;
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
        tabIndex: -1,
        role: 'dialog',
        'aria-label': t('label'),
        'aria-modal': isModal ? true : undefined,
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
          h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
            openHistory ? h('button', {
              type: 'button',
              onClick: () => { setExpanded(false); openHistory(sessionId); },
              style: {
                border: `1px solid var(--dsw-alias-border-l2, ${fallbackBorder})`,
                borderRadius: 6, padding: '3px 8px',
                background: 'transparent', color: `var(--dsw-alias-label-secondary, ${fallbackMuted})`,
                font: 'inherit', fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap',
              },
            }, t('viewHistory')) : null,
            h('button', { type: 'button', onClick: () => setExpanded(false), 'aria-label': t('close'), style: { border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 18 } }, '×'),
          ),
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
                h(RetryGlyph, { size: 15 }),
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
          alignItems: isNarrow ? 'flex-end' : (isHero ? 'center' : 'flex-start'),
          justifyContent: isModal ? 'center' : 'flex-end',
          padding: isNarrow ? 0 : '56px 24px 24px',
          boxSizing: 'border-box',
          background: isModal ? 'var(--dsw-alias-bg-mask-drop, #0008)' : 'transparent',
          backdropFilter: isModal ? 'blur(2px)' : undefined,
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
          ref: triggerRef,
          type: 'button',
          'aria-label': `${t('label')} — ${state === null ? t('loading') : error ? t('failed') : state.enabled ? t('enabled') : t('disabled')}`,
          'aria-expanded': expanded,
          'aria-haspopup': 'dialog',
          title: `${t('label')}: ${state === null ? t('loading') : error ? t('failed') : state.enabled ? t('enabled') : t('disabled')}`,
          onPointerDown: (event) => { event.stopPropagation(); },
          onClick: (event) => { event.preventDefault(); event.stopPropagation(); setExpanded((open) => !open); },
          style: isHero ? {
            height: 30, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
            padding: '0 10px', borderRadius: 999,
            border: `1px solid var(--dsw-alias-border-l2, ${fallbackBorder})`,
            background: expanded || state?.enabled
              ? (colorScheme === 'dark'
                ? 'var(--dsw-alias-interactive-bg-hover, #34373c)'
                : 'var(--dsw-alias-fill-l1, #f2f4f7)')
              : 'transparent',
            color: iconColor, cursor: 'pointer', font: 'inherit', fontSize: 12, lineHeight: '16px', whiteSpace: 'nowrap',
          } : {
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
          h(RetryGlyph, { size: isHero ? 15 : 18 }),
          isHero ? h('span', null, state?.enabled ? `${t('label')} · ${t('yes')}` : t('label')) : null,
          state?.enabled ? h('span', {
            style: isHero
              ? { width: 6, height: 6, borderRadius: '50%', background: '#4b9b78', flexShrink: 0 }
              : { position: 'absolute', width: 7, height: 7, right: 2, top: 2, borderRadius: '50%', background: '#4b9b78', boxShadow: '0 0 0 2px var(--dsw-alias-bg-layer-1, #fff)' },
          }) : null,
        ),
        popover,
      );
    }

    const LOCALES = {
      en: {
        label: 'Auto-retry',
        panel: 'Retry History',
        pageTitle: 'Retry & Switch History',
        enabled: 'On',
        disabled: 'Off',
        yes: 'On',
        no: 'Off',
        close: 'Close',
        dismiss: 'Dismiss',
        loading: 'Loading…',
        failed: 'Failed',
        toggle: 'Enable or disable automatic retries for this session',
        retryRead: 'Could not load retry and switch settings',
        reload: 'Retry loading',
        interval: 'Wait',
        limit: 'Max',
        infinite: '∞',
        pool: 'Model pool',
        poolOrder: 'checked models are tried in order',
        refreshModels: 'Refresh model catalog',
        thinking: 'Thinking strength for this model',
        default: 'Default',
        thinkingUnavailable: 'No effort option',
        noModels: 'No models available',
        viewHistory: 'Retry history',
        refresh: 'Refresh',
        refreshing: 'Updating…',
        live: 'Auto-refresh',
        clearAllHistory: 'Clear all',
        clearSessionHistory: 'Clear session',
        confirmClearAll: 'Confirm clear all',
        confirmClearSession: 'Confirm clear',
        clearing: 'Clearing…',
        cancel: 'Cancel',
        summaryAria: 'Retry history summary',
        statTotal: 'Total events',
        statSwitches: 'Model switches',
        statRetries: 'Same-model retries',
        statExhausted: 'Limit reached',
        sessionFilter: 'Filter by session',
        allSessions: 'All sessions',
        kindSwitch: 'Model switch',
        kindRetry: 'Same-model retry',
        kindExhausted: 'Limit reached',
        outcomeSucceeded: 'Retry succeeded',
        outcomeSwitchFailed: 'Target also failed',
        outcomeRetryFailed: 'Retry also failed',
        outcomePending: 'Waiting for response',
        searchPlaceholder: 'Search error code, message, model, provider, or session…',
        attemptPrefix: 'Retry #',
        attemptSuffix: '',
        exhaustedAfter: 'Stopped after retries:',
        exhaustedSuffix: '',
        waited: 'waited',
        failedAt: 'Failed at',
        retriedAt: 'Retried at',
        stepCause: 'Cause',
        sameRouteNote: 'retried on same route',
        exhaustedNote: 'max retry limit reached, stopped retrying',
        unknownModel: 'unknown model',
        showMore: 'Show more',
        showLess: 'Show less',
        sessionLabel: 'Session',
        filterThisSession: 'This session',
        showAllSessions: 'All sessions',
        openSession: 'Open session',
        emptyTitle: 'No retry history yet',
        emptyHint: 'Enable Auto-retry in any conversation header. When a model request fails, timestamps, error details, and model switches will be recorded here automatically.',
        noMatchesTitle: 'No matching records',
        noMatchesHint: 'Try clearing the search query or switching the session / event type filter.',
        resetFilters: 'Reset filters',
        showingPrefix: 'Showing',
        showingSuffix: 'records (newest first)',
        justNow: 'just now',
        secAgo: 's ago',
        minAgo: 'm ago',
        hrAgo: 'h ago',
        dayAgo: 'd ago',
      },
      zh: {
        label: '自动重试',
        panel: '重试历史',
        pageTitle: '自动重试与模型轮换历史',
        enabled: '已开启',
        disabled: '已关闭',
        yes: '开',
        no: '关',
        close: '关闭',
        dismiss: '关闭通知',
        loading: '读取中…',
        failed: '失败',
        toggle: '开启或关闭此会话的自动重试',
        retryRead: '读取恢复设置失败',
        reload: '重试读取',
        interval: '间隔',
        limit: '上限',
        infinite: '无限',
        pool: '模型池',
        poolOrder: '按勾选顺序轮换',
        refreshModels: '刷新模型列表',
        thinking: '该模型的思考强度',
        default: '默认',
        thinkingUnavailable: '无强度选项',
        noModels: '暂无可用模型',
        viewHistory: '查看历史',
        refresh: '刷新',
        refreshing: '同步中…',
        live: '自动刷新',
        clearAllHistory: '清空全部',
        clearSessionHistory: '清空此会话',
        confirmClearAll: '确认清空全部',
        confirmClearSession: '确认清空',
        clearing: '清空中…',
        cancel: '取消',
        summaryAria: '重试统计概览',
        statTotal: '总记录数',
        statSwitches: '模型轮换',
        statRetries: '同模型重试',
        statExhausted: '达上限终止',
        sessionFilter: '按会话筛选',
        allSessions: '全部会话',
        kindSwitch: '模型轮换',
        kindRetry: '同模型重试',
        kindExhausted: '达上限终止',
        outcomeSucceeded: '本次重试成功',
        outcomeSwitchFailed: '切换后仍失败',
        outcomeRetryFailed: '重试后仍失败',
        outcomePending: '等待响应',
        searchPlaceholder: '搜索错误码、报错信息、模型、提供方或会话 ID…',
        attemptPrefix: '第 ',
        attemptSuffix: ' 次重试',
        exhaustedAfter: '已达上限，共重试',
        exhaustedSuffix: ' 次',
        waited: '等待',
        failedAt: '失败于',
        retriedAt: '重试于',
        stepCause: '失败原因',
        sameRouteNote: '保持原路由重试',
        exhaustedNote: '已达到最大重试次数上限，未继续重试',
        unknownModel: '未知模型',
        showMore: '展开全部',
        showLess: '收起',
        sessionLabel: '所属会话',
        filterThisSession: '只看此会话',
        showAllSessions: '查看全部会话',
        openSession: '打开会话',
        emptyTitle: '暂无重试记录',
        emptyHint: '在任意对话标题栏开启“自动重试”后，模型请求失败时的报错详情、精确时间与模型轮换记录会自动持久保存在这里。',
        noMatchesTitle: '没有匹配的记录',
        noMatchesHint: '可尝试清空搜索词，或切换会话与事件类型筛选条件。',
        resetFilters: '重置筛选',
        showingPrefix: '共显示',
        showingSuffix: '条记录（按时间倒序）',
        justNow: '刚刚',
        secAgo: ' 秒前',
        minAgo: ' 分钟前',
        hrAgo: ' 小时前',
        dayAgo: ' 天前',
      },
    };

    return {
      inject: ['slots', 'remote', 'locale'],
      async apply(ctx) {
        // Cordis rejects `ctx.remote.retryAndSwitch` unless that exact service is
        // injected, so the namespace is reached through a child ctx created by
        // ctx.inject() AFTER this plugin mounts it. Awaiting the mount alone is not
        // enough: the namespace service appears only once the mount has settled.
        let mountFailure = null;
        let namespaceCtx;
        let layoutService;
        let uiWorkspaceService;
        let sessionsService;
        let unmountRemote = null;
        let disposed = false;
        const mount = ctx.remote.$mount(retryAndSwitchRemote).then((unmount) => {
          if (disposed) {
            if (typeof unmount === 'function') {
              return Promise.resolve(unmount()).catch((error) => {
                console.warn('[retry-and-switch] Deferred Remote unmount failed:', error);
              });
            }
            return undefined;
          }
          unmountRemote = unmount;
          return undefined;
        }).catch((error) => {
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
        // Optional shell services: keep the plugin resilient if a host or test omits them.
        ctx.inject(['layout'], (c) => {
          layoutService = c.layout;
          c.effect(() => () => { if (layoutService === c.layout) layoutService = undefined; });
        });
        ctx.inject(['uiWorkspace'], (c) => {
          uiWorkspaceService = c.uiWorkspace;
          c.effect(() => () => { if (uiWorkspaceService === c.uiWorkspace) uiWorkspaceService = undefined; });
        });
        ctx.inject(['sessions'], (c) => {
          sessionsService = c.sessions;
          c.effect(() => () => { if (sessionsService === c.sessions) sessionsService = undefined; });
        });

        async function withNamespace(run) {
          await mount;
          if (mountFailure !== null) throw mountFailure;
          if (namespaceCtx === undefined) {
            let timer;
            try {
              await Promise.race([
                Promise.resolve(namespaceReady),
                new Promise((resolve) => { timer = setTimeout(resolve, 3000); }),
              ]);
            } finally {
              clearTimeout(timer);
            }
          }
          if (namespaceCtx === undefined) throw new Error('Remote namespace "remote.retryAndSwitch" never became available');
          return run(namespaceCtx.remote.retryAndSwitch);
        }

        function openHistory(sessionId = null) {
          setHistoryFocus(sessionId);
          try {
            layoutService?.selectPanel?.(PANEL_ID);
          } catch (error) {
            console.warn('[retry-and-switch] failed to open history panel:', error);
          }
        }

        function readSessionTitles() {
          const map = new Map();
          try {
            const snapshot = sessionsService?.list?.getSnapshot?.();
            if (snapshot?.byId && typeof snapshot.byId === 'object') {
              for (const [key, row] of Object.entries(snapshot.byId)) {
                const id = row?.sessionId ?? row?.id ?? key;
                const title = row?.title ?? row?.projectionValues?.title ?? row?.name;
                if (id && title) map.set(String(id), String(title));
              }
            }
            if (snapshot?.projectionsBySession && typeof snapshot.projectionsBySession === 'object') {
              for (const [id, proj] of Object.entries(snapshot.projectionsBySession)) {
                const title = proj?.values?.title ?? proj?.title;
                if (id && title && !map.has(String(id))) map.set(String(id), String(title));
              }
            }
            const rows = Array.isArray(snapshot) ? snapshot : (Array.isArray(snapshot?.items) ? snapshot.items : []);
            for (const row of rows) {
              const id = row?.sessionId ?? row?.id;
              const title = row?.title ?? row?.name;
              if (id && title && !map.has(String(id))) map.set(String(id), String(title));
            }
          } catch { /* Session titles are best-effort. */ }
          return map;
        }

        function openSession(sessionId) {
          try {
            uiWorkspaceService?.openSession?.(sessionId);
          } catch (error) {
            console.warn('[retry-and-switch] failed to open session:', error);
          }
        }

        // Own the mount for the plugin's lifetime so an HMR remount withdraws the
        // namespace even if teardown runs before $mount settles; a mount failure
        // is reported by the header control instead of taking the whole Client down.
        ctx.effect(() => async () => {
          disposed = true;
          const unmount = unmountRemote;
          unmountRemote = null;
          if (unmount !== null) await unmount();
        }, 'retry-and-switch: remote mount');
        ctx.effect(() => ctx.locale.register(NS, LOCALES));
        const translate = typeof ctx.locale.bind === 'function'
          ? ctx.locale.bind(NS)
          : (key) => LOCALES.zh[key] ?? LOCALES.en[key] ?? key;

        // Register the standalone full-page Retry History panel and its sidebar entry.
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: () => ({
            hooks: historyFocusHooks,
            readHistory: (filter) => withNamespace(async (ns) => {
              const result = await ns.history(filter ?? {});
              if (!result.ok) throw new Error(`${result.error?.code ?? 'remote'}: ${result.error?.message ?? 'history remote failed'}`);
              return result.value;
            }),
            clearHistory: (sessionId) => withNamespace(async (ns) => {
              const result = await ns.clearHistory(sessionId ?? null);
              if (!result.ok) throw new Error(`${result.error?.code ?? 'remote'}: ${result.error?.message ?? 'clearHistory remote failed'}`);
              return result.value;
            }),
            readSessionTitles,
            openSession,
            canOpenSession: () => Boolean(uiWorkspaceService),
          }),
        }, RetryHistoryPage));

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 50,
          locale: NS,
          label: () => translate('panel'),
        }, RetryHistoryPanelIcon));

        // Keep this control in the header utilities rail, outside the flexible title
        // cluster. Breadcrumbs and the subagent switcher may grow/shrink while a
        // worker runs; a utility action stays anchored at the far right.
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'retry-and-switch.retry-toast', locale: NS,
          inject: () => ({ hooks: retryToastHooks, dismiss: dismissRetryToast, openHistory }),
        }, RetryStatusToast));

        const sessionControlHandlers = () => ({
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
          openHistory,
          subscribeCatalog: (listener) => ctx.remote.$on('llm/adapters-updated', listener),
          subscribeSettings: (listener) => ctx.remote.$on('settings/document-updated', listener),
          subscribeCredentials: (listener) => ctx.remote.$on('credentials/record-updated', listener),
          subscribeCredentialRef: (listener) => ctx.remote.$on('credentials/reference-updated', listener),
        });

        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities', id: 'retry-and-switch-controls', order: 35, locale: NS,
          inject: () => sessionControlHandlers(),
        }, RetryAndSwitchControls));

        // On a blank New Session, DSH hides `conversation.session.header.utilities`;
        // exposing the same per-session control in `conversation.hero.options` lets
        // users enable Auto-retry and pick a model pool before sending the first message.
        ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
          name: 'conversation.hero.options', id: 'retry-and-switch-hero-controls', order: 35, locale: NS,
          inject: () => ({ ...sessionControlHandlers(), variant: 'hero' }),
        }, RetryAndSwitchControls));
      },
    };
  },
});
