import React, { useEffect, useState } from 'react';
import { getLanguageOption, getUIStrings } from '../../shared/i18n';
import { formatActionSummary } from '../../shared/safety';
import type { AgentSnapshot, OverlayAnnotation } from '../../shared/types';

function toPct(v: number): string {
  return `${Math.max(0, Math.min(100, v / 10))}%`;
}

export function OverlayApp() {
  const [snap, setSnap] = useState<AgentSnapshot | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    void window.skydesk.getSnapshot().then(setSnap);
    return window.skydesk.onSnapshot(setSnap);
  }, []);

  useEffect(() => {
    if (!snap) return;
    document.documentElement.dir = getLanguageOption(snap.uiLanguage).dir;
  }, [snap?.uiLanguage]);

  useEffect(() => {
    if (!snap?.pendingApproval) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [snap?.pendingApproval?.id]);

  if (!snap) return null;

  const strings = getUIStrings(snap.uiLanguage);
  const accent = snap.overlayTheme.accentColor || '#38BDF8';
  const cursorColor = snap.overlayTheme.cursorColor || accent;
  const isLive =
    snap.overlayTheme.showScreenBorder &&
    (snap.status === 'listening' || snap.status === 'acting' || snap.status === 'thinking');

  const removeMark = (id: string) => {
    window.skydesk.setOverlayInteractive(false);
    void window.skydesk.clearAnnotations(id);
  };

  const renderSvgMark = (a: OverlayAnnotation) => {
    const cx = a.x;
    const cy = a.y;
    const w = a.width ?? 90;
    const h = a.height ?? 70;
    const color = a.textColor && a.shape !== 'note' ? a.textColor : accent;

    if (a.shape === 'circle') {
      return (
        <ellipse
          key={a.id}
          cx={cx}
          cy={cy}
          rx={w / 2}
          ry={h / 2}
          fill="rgba(56,189,248,0.08)"
          stroke={color}
          strokeWidth={3.2}
        />
      );
    }

    if (a.shape === 'zoom') {
      return (
        <rect
          key={a.id}
          x={cx - w / 2}
          y={cy - h / 2}
          width={Math.max(12, w)}
          height={Math.max(12, h)}
          rx={6}
          fill="rgba(16,185,129,0.06)"
          stroke="#10b981"
          strokeWidth={2.5}
          strokeDasharray="10 6"
        />
      );
    }

    if (a.shape === 'rect') {
      const rx = a.x2 !== undefined ? Math.min(cx, a.x2) : cx - w / 2;
      const ry = a.y2 !== undefined ? Math.min(cy, a.y2) : cy - h / 2;
      const rw = a.x2 !== undefined ? Math.abs(a.x2 - cx) : w;
      const rh = a.y2 !== undefined ? Math.abs(a.y2 - cy) : h;
      return (
        <rect
          key={a.id}
          x={rx}
          y={ry}
          width={Math.max(12, rw)}
          height={Math.max(12, rh)}
          rx={8}
          fill="rgba(56,189,248,0.08)"
          stroke={color}
          strokeWidth={3}
        />
      );
    }

    if (a.shape === 'arrow') {
      const x2 = a.x2 ?? Math.min(1000, cx + 80);
      const y2 = a.y2 ?? Math.max(0, cy - 60);
      return (
        <line
          key={a.id}
          x1={cx}
          y1={cy}
          x2={x2}
          y2={y2}
          stroke={color}
          strokeWidth={3.6}
          strokeLinecap="round"
          markerEnd="url(#skydesk-arrow)"
        />
      );
    }

    if (a.shape === 'pointer') {
      return (
        <g key={a.id}>
          <circle cx={cx} cy={cy} r={14} fill="none" stroke={color} strokeWidth={2.5} opacity={0.85} />
          <circle cx={cx} cy={cy} r={5} fill={color} />
        </g>
      );
    }

    return null;
  };

  const pending = snap.pendingApproval;
  const elapsedSec = pending ? (now - pending.createdAt) / 1000 : 0;
  const remainingPct =
    pending && pending.timeoutSeconds > 0
      ? Math.max(0, 100 - (elapsedSec / pending.timeoutSeconds) * 100)
      : 100;

  return (
    <div className="overlay-root">
      <div
        className={`overlay-watch-border ${isLive ? 'active' : ''}`}
        style={isLive ? { borderColor: accent } : undefined}
      />

      <svg className="overlay-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none">
        <defs>
          <marker id="skydesk-arrow" markerWidth="10" markerHeight="10" refX="7" refY="3.5" orient="auto">
            <polygon points="0 0, 10 3.5, 0 7" fill={accent} />
          </marker>
        </defs>
        {snap.annotations.map(renderSvgMark)}
      </svg>

      {snap.annotations.map((a) => {
        if (a.shape === 'note') {
          return (
            <div
              key={a.id}
              className="overlay-note"
              style={{
                left: toPct(a.x),
                top: toPct(a.y),
                color: a.textColor || snap.overlayTheme.textColor,
                background: a.bgColor || snap.overlayTheme.backgroundColor,
              }}
              onMouseEnter={() => window.skydesk.setOverlayInteractive(true)}
              onMouseLeave={() => window.skydesk.setOverlayInteractive(false)}
            >
              {a.label || 'Note'}
              <button
                className="overlay-close-btn"
                style={{ left: 'calc(100% - 10px)', top: '12px' }}
                onClick={() => removeMark(a.id)}
                title="Remove note"
              >
                ×
              </button>
            </div>
          );
        }

        const labelX = a.shape === 'arrow' ? a.x + 12 : a.x;
        const pointsUp = a.shape === 'arrow' && (a.y2 ?? a.y) < a.y;
        const labelY =
          a.shape === 'circle' || a.shape === 'rect' || a.shape === 'zoom'
            ? Math.max(20, a.y - (a.height ?? 70) / 2 - 28)
            : a.shape === 'arrow'
              ? pointsUp
                ? Math.min(975, a.y + 28)
                : Math.max(24, a.y - 28)
              : Math.max(24, a.y - 28);
        const closeX = a.shape === 'circle' || a.shape === 'rect' ? a.x - (a.width ?? 90) / 2 : a.x - 18;
        const closeY = a.shape === 'circle' || a.shape === 'rect' ? a.y - (a.height ?? 70) / 2 : a.y - 18;

        return (
          <React.Fragment key={a.id}>
            {a.label ? (
              <div
                className="overlay-note"
                style={{
                  left: toPct(labelX),
                  top: toPct(labelY),
                  color: snap.overlayTheme.textColor,
                  background: snap.overlayTheme.backgroundColor,
                  padding: a.shape === 'zoom' ? '4px 10px' : '5px 8px 5px 11px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  boxShadow: '0 8px 20px rgba(0, 0, 0, 0.28)',
                }}
                onMouseEnter={() => {
                  if (a.shape !== 'zoom') window.skydesk.setOverlayInteractive(true);
                }}
                onMouseLeave={() => {
                  if (a.shape !== 'zoom') window.skydesk.setOverlayInteractive(false);
                }}
              >
                <span>{a.label}</span>
                {a.shape !== 'zoom' && (
                  <button
                    className="overlay-close-btn"
                    style={{ position: 'static', transform: 'none', flexShrink: 0 }}
                    onClick={() => removeMark(a.id)}
                    title="Dismiss annotation"
                  >
                    ×
                  </button>
                )}
              </div>
            ) : (
              a.shape !== 'zoom' && (
                <button
                  className="overlay-close-btn"
                  style={{ left: toPct(closeX), top: toPct(closeY) }}
                  onMouseEnter={() => window.skydesk.setOverlayInteractive(true)}
                  onMouseLeave={() => window.skydesk.setOverlayInteractive(false)}
                  onClick={() => removeMark(a.id)}
                  title="Dismiss annotation"
                >
                  ×
                </button>
              )
            )}
          </React.Fragment>
        );
      })}

      {snap.cursor.visible && (
        <div className="overlay-cursor" style={{ left: toPct(snap.cursor.x), top: toPct(snap.cursor.y) }}>
          {snap.cursor.clicking && <div className="overlay-cursor-ripple" style={{ borderColor: cursorColor }} />}
          <div className="overlay-cursor-dot" style={{ background: cursorColor, boxShadow: `0 0 18px ${cursorColor}` }} />
          {snap.cursor.label && <div className="overlay-cursor-label">{snap.cursor.label}</div>}
        </div>
      )}

      {pending && (
        <div className="overlay-safety-backdrop">
          <div className="overlay-safety-card">
            <div className={`overlay-risk-badge ${pending.assessment.risk}`}>
              {strings.reviewRequired} · {pending.assessment.risk}
            </div>
            <div style={{ fontSize: 16, fontWeight: 650 }}>{strings.safetyModalTitle}</div>
            <div style={{ fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              {pending.assessment.reason}
            </div>
            <div
              className="mono"
              style={{
                fontSize: 12,
                padding: '9px 11px',
                borderRadius: 10,
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.1)',
                wordBreak: 'break-word',
              }}
            >
              {formatActionSummary(pending.action)}
            </div>
            {pending.timeoutSeconds > 0 && (
              <div className="overlay-progress-track">
                <div className="overlay-progress-fill" style={{ width: `${remainingPct}%` }} />
              </div>
            )}
            <div className="overlay-safety-btns">
              <button className="overlay-btn deny" onClick={() => void window.skydesk.resolveApproval(false)}>
                {strings.deny} ({Math.max(0, Math.ceil(pending.timeoutSeconds - elapsedSec))}s)
              </button>
              <button className="overlay-btn approve" onClick={() => void window.skydesk.resolveApproval(true)}>
                {strings.approveOnce}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
