import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { MsEdgeTTS, OUTPUT_FORMAT } = require('/tmp/video_tools/node_modules/msedge-tts');

const AUDIO_DIR = '/tmp/video_assets/audio';
fs.mkdirSync(AUDIO_DIR, { recursive: true });

const SCENES = [
  { id: 1, name: 'Powerful Opening', start: 0, end: 15 },
  { id: 2, name: 'The Problem', start: 15, end: 35 },
  { id: 3, name: 'Introducing the Solution', start: 35, end: 55 },
  { id: 4, name: 'Live Product Demonstration', start: 55, end: 90 },
  { id: 5, name: 'Explore Website Features', start: 90, end: 115 },
  { id: 6, name: 'How It Works & Technology', start: 115, end: 135 },
  { id: 7, name: 'Powerful Closing', start: 135, end: 150 },
];

const BEATS = [
  // SCENE 1 (0:00 - 0:15)
  {
    id: 's1_1',
    scene: 1,
    minStart: 0.35,
    text: 'Everyday sales, countless transactions, and a credit notebook to manage at busy Indian kirana stores.',
  },
  {
    id: 's1_2',
    scene: 1,
    minStart: 7.4,
    text: 'Meet Dukaan Dost. Speak it, verify it, save it — your voice-first udhaar assistant.',
  },

  // SCENE 2 (0:15 - 0:35)
  {
    id: 's2_1',
    scene: 2,
    minStart: 15.4,
    text: 'During rush hours, writing paper entries or tapping complicated forms slows down the counter.',
  },
  {
    id: 's2_2',
    scene: 2,
    minStart: 22.4,
    text: 'Customer balances are hard to recall, and similar names like two regulars named Ramesh cause confusion.',
  },
  {
    id: 's2_3',
    scene: 2,
    minStart: 30.0,
    text: 'You need speed without sacrificing accuracy.',
  },

  // SCENE 3 (0:35 - 0:55)
  {
    id: 's3_1',
    scene: 3,
    minStart: 35.4,
    text: 'Dukaan Dost introduces a clean principle: Voice In, Quiet Visual Out.',
  },
  {
    id: 's3_2',
    scene: 3,
    minStart: 41.4,
    text: 'Speak or type naturally in Telugu, Tenglish, or everyday English right inside the Voice Desk.',
  },
  {
    id: 's3_3',
    scene: 3,
    minStart: 48.0,
    text: 'Your Customer Khata stays crystal clear on screen, while balances stay off spoken audio by default.',
  },

  // SCENE 4 (0:55 - 1:30)
  {
    id: 's4_1',
    scene: 4,
    minStart: 55.4,
    text: 'Watch an illustrative demo on the live website: Ramesh ki 500 rupees udhaar add cheyyi.',
  },
  {
    id: 's4_2',
    scene: 4,
    minStart: 62.4,
    text: 'Where browser speech recognition is supported, speech converts to text for the built-in deterministic parser.',
  },
  {
    id: 's4_3',
    scene: 4,
    minStart: 69.6,
    text: 'Since two demo customers share the name Ramesh, the desk stops and asks you to pick Ramesh Kumar.',
  },
  {
    id: 's4_4',
    scene: 4,
    minStart: 76.8,
    text: 'Review the editable preview — previous due and new balance — then tap Confirm and Save.',
  },
  {
    id: 's4_5',
    scene: 4,
    minStart: 83.8,
    text: 'Repayments like Suresh 200 rupees ichadu follow the same rule: no accidental saves.',
  },

  // SCENE 5 (1:30 - 1:55)
  {
    id: 's5_1',
    scene: 5,
    minStart: 90.5,
    text: 'Explore Customer Khata to search accounts, filter pending or settled balances, and inspect transaction history.',
  },
  {
    id: 's5_2',
    scene: 5,
    minStart: 98.4,
    text: 'Switch on Privacy mode anytime to mask amounts, customer details, notes, and voice transcripts on screen.',
  },
  {
    id: 's5_3',
    scene: 5,
    minStart: 106.4,
    text: 'Plus, an adjustable Illustrative Estimator models sample twenty-six-day credit volume as an example.',
  },

  // SCENE 6 (1:55 - 2:15)
  {
    id: 's6_1',
    scene: 6,
    minStart: 115.4,
    text: 'Built as a responsive React and TypeScript web prototype, every step stays transparent.',
  },
  {
    id: 's6_2',
    scene: 6,
    minStart: 121.6,
    text: 'Voice or text flows through deterministic browser rules, customer lookup, preview, and explicit confirmation.',
  },
  {
    id: 's6_3',
    scene: 6,
    minStart: 129.0,
    text: 'Entries persist in browser localStorage with no cloud database or external AI engine.',
  },

  // SCENE 7 (2:15 - 2:30)
  {
    id: 's7_1',
    scene: 7,
    minStart: 135.5,
    text: 'Less manual work. More clarity. Better ledger control at your counter.',
  },
  {
    id: 's7_2',
    scene: 7,
    minStart: 141.6,
    text: 'Dukaan Dost. Speak it, verify it, save it. Voice In, Quiet Visual Out.',
  },
];

function getDuration(file) {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file],
    { encoding: 'utf8' },
  ).trim();
  return parseFloat(out);
}

function writeStereoWav(filePath, left, right, sampleRate = 48000) {
  const numSamples = left.length;
  const buffer = Buffer.alloc(44 + numSamples * 4);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + numSamples * 4, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(2, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 4, 28);
  buffer.writeUInt16LE(4, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(numSamples * 4, 40);

  for (let i = 0; i < numSamples; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buffer.writeInt16LE(Math.round(l * 32767), 44 + i * 4);
    buffer.writeInt16LE(Math.round(r * 32767), 46 + i * 4);
  }
  fs.writeFileSync(filePath, buffer);
}

function synthBgm(totalDur, beats) {
  const sr = 48000;
  const totalSamples = Math.ceil(totalDur * sr);
  const L = new Float32Array(totalSamples);
  const R = new Float32Array(totalSamples);

  // Warm fintech chord progression in C Major / A Minor (112 BPM -> step = 0.267857s)
  const stepDur = 60 / 112 / 2; // eighth note ~0.267857s
  const chords = [
    [261.63, 329.63, 392.0, 493.88], // Cmaj7
    [220.0, 261.63, 329.63, 392.0], // Am7
    [174.61, 220.0, 261.63, 349.23], // Fmaj7
    [196.0, 246.94, 293.66, 392.0], // G6
  ];
  const bassNotes = [130.81, 110.0, 87.31, 98.0];
  const arpPattern = [0, 1, 2, 3, 2, 1, 3, 2];

  // Add gentle warm pad per bar (8 eighth notes = 1 bar)
  const barDur = stepDur * 8;
  const totalBars = Math.ceil(totalDur / barDur);

  for (let bar = 0; bar < totalBars; bar++) {
    const cIdx = bar % chords.length;
    const chord = chords[cIdx];
    const bassFreq = bassNotes[cIdx];
    const barStart = bar * barDur;
    const startSample = Math.floor(barStart * sr);
    const endSample = Math.min(totalSamples, Math.floor((barStart + barDur) * sr));

    for (let i = startSample; i < endSample; i++) {
      const localT = (i - startSample) / sr;
      const env = Math.min(1, localT / 0.18) * Math.min(1, (barDur - localT) / 0.2);
      // Warm Rhodes-like pad (fundamental + gentle 2nd harmonic)
      let pad = 0;
      for (const f of chord) {
        pad += Math.sin(2 * Math.PI * f * localT) * 0.045 + Math.sin(2 * Math.PI * f * 2 * localT) * 0.008;
      }
      // Sub-warm bass
      const bassEnv = Math.exp(-localT * 1.4);
      const bass = Math.sin(2 * Math.PI * bassFreq * localT) * 0.09 * bassEnv;
      L[i] += (pad * 0.85 + bass) * env;
      R[i] += (pad * 0.85 + bass) * env;
    }

    // Marimba plucked arpeggio + subtle percussive click
    for (let step = 0; step < 8; step++) {
      const noteStart = barStart + step * stepDur;
      if (noteStart >= totalDur) break;
      const s0 = Math.floor(noteStart * sr);
      const dur = 0.35;
      const s1 = Math.min(totalSamples, s0 + Math.floor(dur * sr));
      const freq = chord[arpPattern[step]] * (step % 4 === 3 ? 2 : 1);
      const pan = step % 2 === 0 ? 0.65 : 0.35;

      for (let i = s0; i < s1; i++) {
        const lt = (i - s0) / sr;
        const nEnv = Math.exp(-lt * 11.5) * Math.min(1, lt / 0.004);
        const tone = (Math.sin(2 * Math.PI * freq * lt) + 0.25 * Math.sin(2 * Math.PI * freq * 2 * lt)) * 0.065 * nEnv;
        L[i] += tone * (1 - pan * 0.5);
        R[i] += tone * (0.5 + pan * 0.5);
      }

      // Soft kick on beats 0 and 4
      if (step === 0 || step === 4) {
        const kEnd = Math.min(totalSamples, s0 + Math.floor(0.14 * sr));
        for (let i = s0; i < kEnd; i++) {
          const lt = (i - s0) / sr;
          const kFreq = 120 * Math.exp(-lt * 24) + 46;
          const kEnv = Math.exp(-lt * 22);
          const kick = Math.sin(2 * Math.PI * kFreq * lt) * 0.11 * kEnv;
          L[i] += kick;
          R[i] += kick;
        }
      }
    }
  }

  // Smooth dynamic ducking under narration beats + gentle fade in/out
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sr;
    let duck = 1.0;
    for (const b of beats) {
      if (t >= b.start - 0.25 && t <= b.end + 0.25) {
        const fadeIn = t < b.start ? 1 - (t - (b.start - 0.25)) / 0.25 : 0;
        const fadeOut = t > b.end ? (t - b.end) / 0.25 : 0;
        const edge = Math.max(fadeIn, fadeOut);
        duck = Math.min(duck, 0.32 + 0.68 * edge);
      }
    }
    const masterFade = Math.min(1, t / 0.8) * Math.min(1, (totalDur - t) / 2.2);
    L[i] *= duck * masterFade * 0.85;
    R[i] *= duck * masterFade * 0.85;
  }

  writeStereoWav(path.join(AUDIO_DIR, 'bgm.wav'), L, R, sr);
}

function synthSfx(totalDur, timeline) {
  const sr = 48000;
  const totalSamples = Math.ceil(totalDur * sr);
  const L = new Float32Array(totalSamples);
  const R = new Float32Array(totalSamples);

  const addTone = (tStart, f0, f1, dur, amp = 0.16) => {
    const s0 = Math.floor(tStart * sr);
    const s1 = Math.min(totalSamples, s0 + Math.floor(dur * sr));
    for (let i = s0; i < s1; i++) {
      const lt = (i - s0) / sr;
      const p = lt / dur;
      const freq = f0 + (f1 - f0) * p;
      const env = Math.min(1, lt / 0.006) * Math.exp(-lt * (4.5 / dur));
      const v = Math.sin(2 * Math.PI * freq * lt) * amp * env;
      L[i] += v;
      R[i] += v;
    }
  };

  const addWhoosh = (tStart, dur = 0.38, amp = 0.08) => {
    const s0 = Math.floor(tStart * sr);
    const s1 = Math.min(totalSamples, s0 + Math.floor(dur * sr));
    let lp = 0;
    for (let i = s0; i < s1; i++) {
      const lt = (i - s0) / sr;
      const p = lt / dur;
      const noise = (Math.random() * 2 - 1);
      lp = lp * 0.92 + noise * 0.08;
      const env = Math.sin(Math.PI * p) * amp;
      L[i] += lp * env;
      R[i] += lp * env;
    }
  };

  // Scene transitions whoosh
  for (const sc of timeline.scenes) {
    if (sc.start > 0) addWhoosh(sc.start - 0.15, 0.35, 0.09);
  }

  // Opening logo reveal chime (7.2s)
  addTone(7.2, 523.25, 659.25, 0.35, 0.14);
  addTone(7.38, 783.99, 783.99, 0.45, 0.12);

  // Voice Desk mic activation (62.2s)
  addTone(62.2, 660, 880, 0.16, 0.15);

  // Duplicate Ramesh selection click (73.5s)
  addTone(73.5, 480, 320, 0.07, 0.16);

  // Confirm & Save chime (81.8s)
  addTone(81.8, 587.33, 587.33, 0.22, 0.14);
  addTone(81.92, 880.0, 880.0, 0.38, 0.14);

  // Repayment saved chime (88.4s)
  addTone(88.4, 523.25, 523.25, 0.22, 0.14);
  addTone(88.52, 783.99, 783.99, 0.38, 0.14);

  // Privacy mode click (98.4s)
  addTone(98.4, 520, 380, 0.08, 0.16);

  // Closing brand finale chime (142.0s)
  addTone(142.0, 523.25, 523.25, 0.5, 0.12);
  addTone(142.15, 659.25, 659.25, 0.55, 0.12);
  addTone(142.3, 783.99, 1046.5, 0.85, 0.12);

  writeStereoWav(path.join(AUDIO_DIR, 'sfx.wav'), L, R, sr);
}

async function synthBeatWithRetry(text, mp3Path, wavPath) {
  if (fs.existsSync(wavPath) && fs.statSync(wavPath).size > 20000) {
    return;
  }
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const tts = new MsEdgeTTS();
      await tts.setMetadata('en-IN-PrabhatNeural', OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
      const { audioStream } = await tts.toStream(text, { rate: '+8%' });
      const chunks = [];
      for await (const chunk of audioStream) chunks.push(chunk);
      fs.writeFileSync(mp3Path, Buffer.concat(chunks));

      execFileSync('ffmpeg', [
        '-loglevel',
        'error',
        '-y',
        '-i',
        mp3Path,
        '-af',
        'silenceremove=start_periods=1:start_silence=0.03:start_threshold=-48dB,areverse,silenceremove=start_periods=1:start_silence=0.05:start_threshold=-48dB,areverse',
        '-ar',
        '48000',
        '-ac',
        '2',
        wavPath,
      ]);
      return;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  throw lastErr;
}

async function synthAll() {
  const measured = [];
  let cursor = 0;

  for (const beat of BEATS) {
    const mp3Path = path.join(AUDIO_DIR, `${beat.id}.mp3`);
    const wavPath = path.join(AUDIO_DIR, `${beat.id}.wav`);
    await synthBeatWithRetry(beat.text, mp3Path, wavPath);

    const dur = getDuration(wavPath);
    const start = Math.max(beat.minStart, cursor + 0.22);
    const end = start + dur;
    cursor = end;
    measured.push({
      id: beat.id,
      scene: beat.scene,
      start: Number(start.toFixed(3)),
      end: Number(end.toFixed(3)),
      duration: Number(dur.toFixed(3)),
      text: beat.text,
      wavPath,
    });
    console.log(`${beat.id}: ${start.toFixed(2)}s -> ${end.toFixed(2)}s (${dur.toFixed(2)}s)`);
  }

  const totalDuration = Number(Math.max(150.0, Math.ceil(cursor + 1.8)).toFixed(1));
  console.log(`TOTAL VIDEO DURATION: ${totalDuration}s`);

  const timeline = {
    totalDuration,
    fps: 30,
    width: 1920,
    height: 1080,
    scenes: SCENES.map((s, idx) =>
      idx === SCENES.length - 1 ? { ...s, end: totalDuration } : s,
    ),
    beats: measured,
  };
  fs.writeFileSync('/tmp/video_assets/timeline_measured.json', JSON.stringify(timeline, null, 2));
  fs.writeFileSync(
    '/app/applet/video/Dukaan_Dost_Timeline.json',
    JSON.stringify(
      {
        ...timeline,
        beats: measured.map(({ wavPath: _w, ...rest }) => rest),
      },
      null,
      2,
    ),
  );

  // SRT subtitles
  const toSrtTime = (sec) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    const ms = Math.round((sec - Math.floor(sec)) * 1000);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
  };
  const srt = measured
    .map((b, i) => `${i + 1}\n${toSrtTime(b.start)} --> ${toSrtTime(b.end)}\n${b.text}\n`)
    .join('\n');
  fs.writeFileSync('/app/applet/Dukaan_Dost_Subtitles.srt', srt);

  // Voiceover script
  const scriptLines = [
    '# Dukaan Dost — Product Explainer Voice-Over Script',
    '',
    '- **Format**: 1920 × 1080 (Full HD, 16:9), 30 FPS',
    `- **Duration**: ${totalDuration.toFixed(1)} seconds (${Math.floor(totalDuration / 60)}m ${Math.round(totalDuration % 60)}s)`,
    '- **Voice**: Natural Indian English (`en-IN-PrabhatNeural`)',
    '',
  ];
  for (const sc of timeline.scenes) {
    scriptLines.push(`## Scene ${sc.id}: ${sc.name} (${toSrtTime(sc.start).slice(3, 8)} – ${toSrtTime(sc.end).slice(3, 8)})`);
    for (const b of measured.filter((m) => m.scene === sc.id)) {
      scriptLines.push(`- **[${b.start.toFixed(1)}s – ${b.end.toFixed(1)}s]** ${b.text}`);
    }
    scriptLines.push('');
  }
  fs.writeFileSync('/app/applet/Dukaan_Dost_Voiceover_Script.md', scriptLines.join('\n'));

  // Mix voice-over track at strict 48kHz stereo
  const inputs = [];
  const filterParts = [];
  measured.forEach((b, idx) => {
    inputs.push('-i', b.wavPath);
    const ms = Math.round(b.start * 1000);
    filterParts.push(`[${idx}:a]adelay=${ms}|${ms}[a${idx}]`);
  });
  const mixLabels = measured.map((_, idx) => `[a${idx}]`).join('');
  filterParts.push(
    `${mixLabels}amix=inputs=${measured.length}:duration=longest:normalize=0,apad=whole_dur=${totalDuration},loudnorm=I=-15:TP=-1.5:LRA=9,aresample=48000[vo]`,
  );

  execFileSync('ffmpeg', [
    '-y',
    ...inputs,
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[vo]',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-t',
    String(totalDuration),
    path.join(AUDIO_DIR, 'voiceover.wav'),
  ]);

  // Synthesize background instrumental music & SFX
  synthBgm(totalDuration, measured);
  synthSfx(totalDuration, timeline);

  // Mix final master stereo audio (voiceover + bgm + sfx)
  execFileSync('ffmpeg', [
    '-y',
    '-i',
    path.join(AUDIO_DIR, 'voiceover.wav'),
    '-i',
    path.join(AUDIO_DIR, 'bgm.wav'),
    '-i',
    path.join(AUDIO_DIR, 'sfx.wav'),
    '-filter_complex',
    '[0:a]volume=1.05[vo];[1:a]volume=0.35[bg];[2:a]volume=0.85[sx];[vo][bg][sx]amix=inputs=3:duration=first:normalize=0,alimiter=limit=0.95[out]',
    '-map',
    '[out]',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-t',
    String(totalDuration),
    path.join(AUDIO_DIR, 'master_audio.wav'),
  ]);

  console.log('Master audio synthesized cleanly!');
}

synthAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
