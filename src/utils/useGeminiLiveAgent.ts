import { useCallback, useEffect, useRef, useState } from 'react';
import type { StorageMode } from '../App';
import { auth } from '../lib/firebase';
import type { CatalogItem, Customer } from '../types/ledger';
import {
  computeRmsLevel,
  float32ToInt16PcmBase64,
  int16PcmBase64ToFloat32,
} from './audioPcm';

export type LiveSessionState = 'idle' | 'connecting' | 'live' | 'speaking' | 'error';

export interface LiveDialogueTurn {
  id: string;
  role: 'user' | 'agent' | 'system';
  text: string;
  interrupted?: boolean;
  timestamp: string;
}

export interface LiveToolCallRequest {
  id?: string;
  name: string;
  args: Record<string, unknown>;
}

interface UseGeminiLiveAgentOptions {
  storageMode: StorageMode;
  language: 'te-en' | 'te' | 'en';
  privacyMode: boolean;
  voiceReadback: boolean;
  customers: Customer[];
  catalogItems: CatalogItem[];
  onExecuteToolCall: (call: LiveToolCallRequest) => Promise<Record<string, unknown>>;
  onInterrupted?: () => void;
  onLatencyMeasured?: (ms: number) => void;
}

export function useGeminiLiveAgent(options: UseGeminiLiveAgentOptions) {
  const [serverConfigured, setServerConfigured] = useState<boolean | null>(null);
  const [liveState, setLiveState] = useState<LiveSessionState>('idle');
  const [micActive, setMicActive] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [dialogue, setDialogue] = useState<LiveDialogueTurn[]>([]);

  const optionsRef = useRef(options);
  optionsRef.current = options;

  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const outputGainRef = useRef<GainNode | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const speechActiveSentRef = useRef<boolean>(false);

  useEffect(() => {
    let mounted = true;
    fetch('/api/gemini/status')
      .then((res) => res.json())
      .then((data: { configured?: boolean }) => {
        if (mounted) {
          setServerConfigured(Boolean(data?.configured));
        }
      })
      .catch(() => {
        if (mounted) setServerConfigured(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  // Mute/unmute 24kHz audio output dynamically when Privacy Mode or Voice Readback changes
  useEffect(() => {
    const silent = options.privacyMode || !options.voiceReadback;
    if (outputGainRef.current && outputCtxRef.current) {
      outputGainRef.current.gain.setValueAtTime(
        silent ? 0 : 1,
        outputCtxRef.current.currentTime,
      );
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'context_update',
          context: {
            storageMode: options.storageMode,
            language: options.language,
            privacyMode: options.privacyMode,
            voiceReadback: options.voiceReadback,
          },
        }),
      );
    }
  }, [options.privacyMode, options.voiceReadback, options.storageMode, options.language]);

  const stopAudioOutput = useCallback(() => {
    for (const node of activeSourcesRef.current) {
      try {
        node.stop();
        node.disconnect();
      } catch {
        // already stopped
      }
    }
    activeSourcesRef.current.clear();
    nextStartTimeRef.current = 0;
  }, []);

  const stopMicCapture = useCallback(() => {
    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {
        // ignore
      }
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    if (inputCtxRef.current) {
      void inputCtxRef.current.close().catch(() => undefined);
      inputCtxRef.current = null;
    }
    setMicActive(false);
    setMicLevel(0);
  }, []);

  const disconnect = useCallback(() => {
    stopMicCapture();
    stopAudioOutput();
    if (outputCtxRef.current) {
      void outputCtxRef.current.close().catch(() => undefined);
      outputCtxRef.current = null;
      outputGainRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    setLiveState('idle');
  }, [stopMicCapture, stopAudioOutput]);

  useEffect(() => {
    return () => {
      disconnect();
    };
  }, [disconnect]);

  const playPcm24k = useCallback(
    (base64Audio: string) => {
      if (!outputCtxRef.current) {
        const ctx = new AudioContext({ sampleRate: 24000 });
        const gain = ctx.createGain();
        const silent = optionsRef.current.privacyMode || !optionsRef.current.voiceReadback;
        gain.gain.value = silent ? 0 : 1;
        gain.connect(ctx.destination);
        outputCtxRef.current = ctx;
        outputGainRef.current = gain;
        nextStartTimeRef.current = ctx.currentTime;
      }
      const ctx = outputCtxRef.current;
      const gain = outputGainRef.current;
      if (!ctx || !gain) return;
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }

      const samples = int16PcmBase64ToFloat32(base64Audio);
      if (samples.length === 0) return;

      const buffer = ctx.createBuffer(1, samples.length, 24000);
      buffer.getChannelData(0).set(samples);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);

      const now = ctx.currentTime;
      const startAt = Math.max(now, nextStartTimeRef.current);
      source.start(startAt);
      nextStartTimeRef.current = startAt + buffer.duration;
      activeSourcesRef.current.add(source);
      setLiveState('speaking');

      source.onended = () => {
        activeSourcesRef.current.delete(source);
        if (activeSourcesRef.current.size === 0) {
          setLiveState((prev) => (prev === 'speaking' ? 'live' : prev));
        }
      };
    },
    [],
  );

  const appendDialogue = useCallback(
    (role: LiveDialogueTurn['role'], text: string, interrupted = false) => {
      const cleaned = text.trim();
      if (!cleaned) return;
      setDialogue((prev) => {
        const last = prev[prev.length - 1];
        // Merge streaming incremental transcription from same role when recent
        if (last && last.role === role && !interrupted && !last.interrupted && prev.length > 0) {
          const updated = [...prev];
          updated[updated.length - 1] = {
            ...last,
            text: last.text.endsWith(' ') || cleaned.startsWith(' ') ? `${last.text}${cleaned}` : `${last.text} ${cleaned}`,
          };
          return updated.slice(-16);
        }
        return [
          ...prev,
          {
            id: `dlg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            role,
            text: cleaned,
            interrupted,
            timestamp: new Date().toISOString(),
          },
        ].slice(-16);
      });
    },
    [],
  );

  const openWebSocketSession = useCallback(
    async (withMic: boolean): Promise<boolean> => {
      setLiveError(null);

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        return true;
      }

      const currentUser = auth.currentUser;
      if (!currentUser) {
        setLiveError('Sign in with Google to use Gemini Live Audio, or switch to Offline Parser.');
        setLiveState('idle');
        return false;
      }

      setLiveState('connecting');
      let idToken: string;
      try {
        idToken = await currentUser.getIdToken();
      } catch {
        setLiveError('Could not verify your Google session for Gemini Live.');
        setLiveState('error');
        return false;
      }

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/live`, [
        'dukaan-live-v1',
        `firebase-bearer.${idToken}`,
      ]);
      wsRef.current = ws;

      const connected = await new Promise<boolean>((resolve) => {
        let settled = false;
        const timer = window.setTimeout(() => {
          if (!settled) {
            settled = true;
            setLiveError('Timed out connecting to Gemini Live session.');
            setLiveState('error');
            resolve(false);
          }
        }, 12000);

        ws.onopen = () => {
          const cur = optionsRef.current;
          ws.send(
            JSON.stringify({
              type: 'init',
              context: {
                storageMode: cur.storageMode,
                language: cur.language,
                privacyMode: cur.privacyMode,
                voiceReadback: cur.voiceReadback,
                customerSummary: cur.customers.slice(0, 15).map((c) => ({
                  id: c.id,
                  name: c.name,
                  tag: c.tag,
                  balance: c.balance,
                })),
                catalogSummary: cur.catalogItems.slice(0, 15).map((i) => ({
                  name: i.name,
                  unit: i.unit,
                  price: i.price,
                  stock_qty: i.stock_qty,
                })),
              },
            }),
          );
        };

        ws.onmessage = async (event) => {
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(String(event.data)) as Record<string, unknown>;
          } catch {
            return;
          }

          if (msg.type === 'ready') {
            if (!settled) {
              settled = true;
              window.clearTimeout(timer);
              setLiveState('live');
              resolve(true);
            }
            return;
          }

          if (msg.type === 'error') {
            const errText = String(msg.message ?? 'Gemini Live error.');
            setLiveError(errText);
            setLiveState('error');
            if (!settled) {
              settled = true;
              window.clearTimeout(timer);
              resolve(false);
            }
            return;
          }

          if (msg.type === 'audio' && typeof msg.data === 'string') {
            playPcm24k(msg.data);
            return;
          }

          if (msg.type === 'interrupted') {
            stopAudioOutput();
            setLiveState('live');
            appendDialogue('system', 'Barge-in detected — stopped audio and listening to correction.', true);
            optionsRef.current.onInterrupted?.();
            return;
          }

          if (msg.type === 'input_transcript' && typeof msg.text === 'string') {
            appendDialogue('user', msg.text);
            return;
          }

          if (msg.type === 'output_transcript' && typeof msg.text === 'string') {
            appendDialogue('agent', msg.text);
            return;
          }

          if (msg.type === 'latency' && typeof msg.ms === 'number') {
            setLatencyMs(msg.ms);
            optionsRef.current.onLatencyMeasured?.(msg.ms);
            return;
          }

          if (msg.type === 'tool_call' && Array.isArray(msg.calls)) {
            const responses: Array<{ id?: string; name: string; response: Record<string, unknown> }> = [];
            for (const rawCall of msg.calls) {
              const c = rawCall as { id?: string; name?: string; args?: Record<string, unknown> };
              const callName = String(c.name ?? '');
              try {
                const res = await optionsRef.current.onExecuteToolCall({
                  id: c.id,
                  name: callName,
                  args: (c.args ?? {}) as Record<string, unknown>,
                });
                responses.push({ id: c.id, name: callName, response: res });
              } catch (err) {
                responses.push({
                  id: c.id,
                  name: callName,
                  response: {
                    status: 'TOOL_EXECUTION_ERROR',
                    error: err instanceof Error ? err.message : 'Tool failed.',
                  },
                });
              }
            }
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'tool_result', responses }));
            }
            return;
          }

          if (msg.type === 'closed') {
            setLiveState('idle');
            stopMicCapture();
          }
        };

        ws.onerror = () => {
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            setLiveError('Could not connect to /live WebSocket.');
            setLiveState('error');
            resolve(false);
          }
        };

        ws.onclose = () => {
          stopMicCapture();
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            resolve(false);
          } else {
            setLiveState((prev) => (prev === 'error' ? 'error' : 'idle'));
          }
        };
      });

      if (!connected) {
        return false;
      }

      if (withMic) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
          mediaStreamRef.current = stream;
          const inputCtx = new AudioContext({ sampleRate: 16000 });
          inputCtxRef.current = inputCtx;
          const source = inputCtx.createMediaStreamSource(stream);
          const processor = inputCtx.createScriptProcessor(4096, 1, 1);
          processorRef.current = processor;

          processor.onaudioprocess = (e) => {
            const channel = e.inputBuffer.getChannelData(0);
            const rms = computeRmsLevel(channel);
            setMicLevel(rms);
            if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
              const speechActive = rms > 0.08 && !speechActiveSentRef.current;
              if (speechActive) {
                speechActiveSentRef.current = true;
              } else if (rms < 0.03) {
                speechActiveSentRef.current = false;
              }
              wsRef.current.send(
                JSON.stringify({
                  type: 'audio',
                  data: float32ToInt16PcmBase64(channel),
                  speechActive,
                }),
              );
            }
          };

          source.connect(processor);
          processor.connect(inputCtx.destination);
          setMicActive(true);
        } catch (err) {
          setLiveError(
            err instanceof Error
              ? `Microphone unavailable (${err.message}). You can still send live text turns below.`
              : 'Microphone unavailable. You can still send live text turns below.',
          );
          setMicActive(false);
        }
      }

      return true;
    },
    [appendDialogue, playPcm24k, stopAudioOutput, stopMicCapture],
  );

  const startVoiceSession = useCallback(async () => {
    return openWebSocketSession(true);
  }, [openWebSocketSession]);

  const sendTextTurn = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return false;
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        const ok = await openWebSocketSession(false);
        if (!ok) return false;
      }
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return false;

      // If agent audio is currently playing, typing/sending a new correction acts as barge-in
      if (activeSourcesRef.current.size > 0) {
        stopAudioOutput();
        appendDialogue('system', 'Interrupted previous reply with updated instruction.', true);
        optionsRef.current.onInterrupted?.();
      }
      appendDialogue('user', trimmed);
      wsRef.current.send(JSON.stringify({ type: 'text', text: trimmed }));
      return true;
    },
    [appendDialogue, openWebSocketSession, stopAudioOutput],
  );

  const clearDialogue = useCallback(() => {
    setDialogue([]);
  }, []);

  return {
    serverConfigured,
    liveState,
    micActive,
    micLevel,
    latencyMs,
    liveError,
    dialogue,
    startVoiceSession,
    sendTextTurn,
    disconnect,
    clearDialogue,
  };
}
