import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Eraser,
  Mic,
  MicOff,
  Play,
  Send,
  Settings,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { getLanguageOption, getSpeechTag, getUIStrings } from '../../shared/i18n';
import type { AgentSnapshot } from '../../shared/types';
import { RealtimeAudioEngine, speakFallbackText } from '../audio/audioEngine';

export function HudApp() {
  const [snap, setSnap] = useState<AgentSnapshot | null>(null);
  const [prompt, setPrompt] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [lastEscAt, setLastEscAt] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<RealtimeAudioEngine | null>(null);
  const speechRef = useRef<{ stop: () => void } | null>(null);
  const lastSpokenRef = useRef('');

  useEffect(() => {
    audioRef.current = new RealtimeAudioEngine();
    void window.skydesk.getSnapshot().then(setSnap);
    const unsubSnap = window.skydesk.onSnapshot(setSnap);
    const unsubAudio = window.skydesk.onAudioOut((chunk) => {
      audioRef.current?.playPcmChunk(chunk.base64Pcm, chunk.sampleRate);
    });
    return () => {
      unsubSnap();
      unsubAudio();
      audioRef.current?.stopMic();
      audioRef.current?.stopPlayback();
      speechRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    if (!snap) return;
    document.documentElement.dir = getLanguageOption(snap.uiLanguage).dir;
  }, [snap?.uiLanguage]);

  useEffect(() => {
    if (!rootRef.current) return;
    const obs = new ResizeObserver(() => {
      const h = rootRef.current?.getBoundingClientRect().height ?? 78;
      window.skydesk.resizeHud(h + 4);
    });
    obs.observe(rootRef.current);
    return () => obs.disconnect();
  }, [expanded, snap?.pendingApproval, snap?.lastAssistantText]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const active = document.activeElement;
      if (active && active.tagName === 'INPUT' && prompt.length > 0) return;
      const now = Date.now();
      if (now - lastEscAt <= 1000) {
        setLastEscAt(0);
        void window.skydesk.stopSession('Stopped via double-Escape');
      } else {
        setLastEscAt(now);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lastEscAt, prompt.length]);

  useEffect(() => {
    if (!snap) return;
    const isActive = snap.status === 'listening' || snap.status === 'acting' || snap.status === 'thinking';
    const shouldListen = !snap.micMuted && isActive;

    if (!shouldListen) {
      audioRef.current?.stopMic();
      speechRef.current?.stop();
      speechRef.current = null;
      setMicLevel(0);
      return;
    }

    if (snap.transportMode === 'realtime' && (snap.activeProvider === 'openai' || snap.activeProvider === 'gemini')) {
      const rate = snap.activeProvider === 'gemini' ? 16000 : 24000;
      void audioRef.current?.startMic(rate, (chunk, sr) => window.skydesk.sendAudioChunk(chunk, sr), setMicLevel);
      return;
    }

    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (Recognition && !speechRef.current) {
      const rec = new Recognition();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = getSpeechTag(snap.language);
      rec.onresult = (ev) => {
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const item = ev.results[i];
          if (item.isFinal) {
            const text = item[0].transcript.trim();
            if (text) void window.skydesk.sendPrompt(text);
          }
        }
      };
      try {
        rec.start();
        speechRef.current = rec;
      } catch {
        // ignore mic busy error
      }
    }
  }, [snap?.micMuted, snap?.status, snap?.transportMode, snap?.activeProvider, snap?.language]);

  useEffect(() => {
    if (!snap || snap.speakerMuted || snap.transportMode === 'realtime') return;
    if (snap.lastAssistantText && snap.lastAssistantText !== lastSpokenRef.current) {
      lastSpokenRef.current = snap.lastAssistantText;
      speakFallbackText(snap.lastAssistantText, getSpeechTag(snap.language));
    }
  }, [snap?.lastAssistantText, snap?.speakerMuted, snap?.transportMode, snap?.language]);

  const strings = getUIStrings(snap?.uiLanguage ?? 'en');
  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = prompt.trim();
    if (!text) return;
    setPrompt('');
    setExpanded(true);
    await window.skydesk.sendPrompt(text);
  };

  const toggleMic = async () => {
    if (!snap) return;
    const nextMuted = !snap.micMuted;
    await window.skydesk.updateSettings({ micMuted: nextMuted });
    if (!nextMuted && snap.status === 'idle') await window.skydesk.startSession();
  };

  const toggleSpeaker = async () => {
    if (!snap) return;
    await window.skydesk.updateSettings({ speakerMuted: !snap.speakerMuted });
    if (!snap.speakerMuted) audioRef.current?.stopPlayback();
  };

  const status = snap?.status ?? 'idle';
  const isRunning = status !== 'idle' && status !== 'error';
  const showDrawer = expanded || Boolean(snap?.pendingApproval) || status === 'paused_user' || status === 'error';

  const currentTargetId = snap?.activeConnectorId ? `conn:${snap.activeConnectorId}` : `provider:${snap?.activeProvider ?? 'openai'}`;

  const bars = [0.45, 0.9, 0.65, 1.0, 0.55].map((mult, idx) => {
    const activeLevel = !snap?.micMuted && isRunning ? Math.max(0.22, micLevel) : 0.14;
    const px = Math.round(4 + activeLevel * 14 * mult);
    return <span key={idx} className="hud-wave-bar" style={{ height: `${px}px` }} />;
  });

  return (
    <div ref={rootRef} className="hud-shell">
      <form className="hud-pill" onSubmit={(e) => void handleSubmit(e)}>
        <span className={`hud-brand-dot ${status}`} title={`Status: ${status}`} />
        <div className="hud-waveform" aria-hidden="true">
          {bars}
        </div>

        <input
          className="hud-input"
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={status === 'paused_user' ? strings.hudPausedPlaceholder : strings.hudPlaceholder}
          aria-label="SkyDesk instruction"
        />

        {prompt.trim() ? (
          <button type="submit" className="hud-icon-btn active" title="Send">
            <Send size={15} />
          </button>
        ) : null}

        <button
          type="button"
          className={`hud-icon-btn ${!snap?.micMuted ? 'active' : ''}`}
          onClick={() => void toggleMic()}
          title={snap?.micMuted ? 'Unmute microphone' : 'Mute microphone'}
        >
          {snap?.micMuted ? <MicOff size={15} /> : <Mic size={15} />}
        </button>

        {status === 'paused_user' ? (
          <button
            type="button"
            className="hud-icon-btn warn"
            onClick={() => void window.skydesk.resumeSession()}
            title="Resume"
          >
            <Play size={14} />
          </button>
        ) : isRunning ? (
          <button
            type="button"
            className="hud-icon-btn danger"
            onClick={() => void window.skydesk.stopSession('Stopped by user')}
            title="Stop (Esc×2)"
          >
            <Square size={13} fill="currentColor" />
          </button>
        ) : null}

        <button type="button" className="hud-icon-btn" onClick={() => setExpanded((v) => !v)} title="Toggle drawer">
          {showDrawer ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
        <button type="button" className="hud-icon-btn" onClick={() => window.skydesk.openSettings()} title="Settings">
          <Settings size={15} />
        </button>
        <button type="button" className="hud-icon-btn" onClick={() => window.skydesk.minimizeHud()} title="Hide to tray">
          <X size={15} />
        </button>
      </form>

      {showDrawer && snap && (
        <div className="hud-drawer">
          <div className="hud-status-row">
            <select
              className="hud-provider-tag mono"
              style={{ border: '1px solid var(--border-hairline)', cursor: 'pointer', outline: 'none', maxWidth: 230 }}
              value={currentTargetId}
              onChange={(e) => {
                const target = snap.availableTargets.find((t) => t.id === e.target.value);
                if (target) void window.skydesk.switchTarget(target.provider, target.connectorId);
              }}
              aria-label="Active AI connector"
            >
              {snap.availableTargets.map((t) => (
                <option key={t.id} value={t.id} style={{ background: '#131720', color: '#f1f5f9' }}>
                  {t.label} · {t.model}
                </option>
              ))}
            </select>
            <span className="hud-status-msg">{snap.statusText}</span>
          </div>

          {snap.pendingApproval && (
            <div className="hud-safety-bar">
              <div>
                <strong>{strings.reviewRequired}:</strong> {snap.pendingApproval.assessment.reason}
              </div>
              <div className="hud-safety-actions">
                <button className="hud-chip-btn deny" onClick={() => void window.skydesk.resolveApproval(false)}>
                  {strings.deny}
                </button>
                <button className="hud-chip-btn approve" onClick={() => void window.skydesk.resolveApproval(true)}>
                  {strings.approveOnce}
                </button>
              </div>
            </div>
          )}

          {(snap.lastAssistantText || snap.lastTranscript) && (
            <div className="hud-transcript-box">
              {snap.lastTranscript && (
                <div style={{ marginBottom: snap.lastAssistantText ? 6 : 0, color: 'var(--text-secondary)' }}>
                  <div className="hud-transcript-label">You</div>
                  {snap.lastTranscript}
                </div>
              )}
              {snap.lastAssistantText && (
                <div>
                  <div className="hud-transcript-label">SkyDesk</div>
                  {snap.lastAssistantText}
                </div>
              )}
            </div>
          )}

          <div className="hud-footer-actions">
            <div style={{ display: 'flex', gap: 4 }}>
              <button className="hud-link-btn" onClick={() => void toggleSpeaker()}>
                {snap.speakerMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                {snap.speakerMuted ? 'Muted' : 'Audio'}
              </button>
              <button className="hud-link-btn" onClick={() => void window.skydesk.clearAnnotations()}>
                <Eraser size={13} /> {strings.clearMarks} ({snap.annotations.length})
              </button>
              <button className="hud-link-btn" onClick={() => void window.skydesk.runDemo()}>
                <Play size={12} /> {strings.demo}
              </button>
            </div>
            <span className="mono">
              {snap.simulatorMode ? 'SIM · ' : ''}Esc×2 · {snap.actionCount} acts
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
