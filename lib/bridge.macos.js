#!/usr/bin/env node
// macOS system bridge for dsh-music. One JSON command/result per stdin/stdout line.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const COVER_DIR = path.join(os.tmpdir(), 'dsh-music');
const OSASCRIPT = '/usr/bin/osascript';
const children = new Set();
const fetches = new Set();
const pending = new Set();
let shuttingDown = false;
let lastError = '';

function emit(value) {
  if (!process.stdout.destroyed) process.stdout.write(JSON.stringify(value) + '\n');
}
function emitError(message) {
  const text = String(message);
  if (text === lastError) return;
  lastError = text;
  emit({ t: 'error', m: text });
}
function track(promise, label) {
  const task = Promise.resolve(promise).catch((error) => {
    if (!shuttingDown) emitError(`${label}: ${error?.message ?? error}`);
  });
  pending.add(task);
  void task.finally(() => pending.delete(task));
  return task;
}

function runProcess(file, args, timeout = 5000, preserveOnShutdown = false) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    child.preserveOnShutdown = preserveOnShutdown;
    children.add(child);
    child.unref();
    let stdout = '', stderr = '', settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      children.delete(child);
      if (error) reject(error); else resolve(value);
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (data) => {
      stdout += data;
      if (stdout.length > 64 * 1024 * 1024) child.kill('SIGKILL');
    });
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('error', (error) => finish(error));
    child.on('close', (code, signal) => {
      if (code === 0) return finish(null, stdout.trim());
      const detail = stderr.trim() || `exit ${code ?? signal}`;
      finish(new Error(`${path.basename(file)}: ${detail}`));
    });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      const kill = setTimeout(() => child.kill('SIGKILL'), 500);
      kill.unref();
    }, timeout);
    timer.unref();
  });
}
const runJxa = (script, timeout = 4000) => runProcess(OSASCRIPT, ['-l', 'JavaScript', '-e', script], timeout);
const runAppleScript = (script, timeout = 4000, preserveOnShutdown = false) => runProcess(OSASCRIPT, ['-e', script], timeout, preserveOnShutdown);

const MEDIA_SCRIPT = String.raw`
ObjC.import('Foundation');
ObjC.import('AppKit');
const loaded = $.NSBundle.bundleWithPath('/System/Library/PrivateFrameworks/MediaRemote.framework/').load;
if (!loaded) throw new Error('cannot load MediaRemote');
const request = $.NSClassFromString('MRNowPlayingRequest');
if (!request) throw new Error('MRNowPlayingRequest unavailable');
function unwrap(v) { return v && v.js !== undefined ? ObjC.deepUnwrap(v) : null; }
function field(info, suffix) { return unwrap(info.valueForKey('kMRMediaRemoteNowPlayingInfo' + suffix)); }
function capabilities(request) {
  const result = {}, array = request.localSupportedCommands;
  if (!array || !array.js) return result;
  for (let i = 0; i < array.count; i++) {
    const object = array.objectAtIndex(i), repr = unwrap(object.dictionaryRepresentation) || {};
    result[Number(object.command)] = repr.enabled === true || repr.enabled === 1 || repr.enabled === 'YES';
  }
  return result;
}
(function() {
  const item = request.localNowPlayingItem;
  if (!item || !item.js) return JSON.stringify({ t: 'media', app: null });
  const info = item.nowPlayingInfo;
  if (!info || !info.js) return JSON.stringify({ t: 'media', app: null });
  const playerPath = request.localNowPlayingPlayerPath;
  const client = playerPath && playerPath.js ? playerPath.client : $();
  const ownBundle = client && client.js ? unwrap(client.bundleIdentifier) : null;
  const parentBundle = client && client.js && client.respondsToSelector('parentApplicationBundleIdentifier')
    ? unwrap(client.parentApplicationBundleIdentifier) : null;
  const pid = client && client.js ? Number(client.processIdentifier) : 0;
  let exe = null;
  if (pid > 0) {
    const running = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    if (running && running.js && running.bundleURL && running.bundleURL.js) exe = unwrap(running.bundleURL.path);
  }
  const playing = Boolean(request.localIsPlaying);
  const reportedRate = field(info, 'PlaybackRate');
  const rate = playing ? (reportedRate === null ? 1 : Number(reportedRate)) : 0;
  const stamp = info.valueForKey('kMRMediaRemoteNowPlayingInfoTimestamp');
  const elapsed = field(info, 'ElapsedTime');
  let at = stamp && stamp.js ? Math.round(Number(stamp.timeIntervalSince1970) * 1000) : elapsed === null ? 0 : Date.now();
  let pos = elapsed === null ? 0 : Math.round(Number(elapsed) * 1000);
  if (playing && at > 0 && rate !== 1) {
    pos = Math.round(pos + (Date.now() - at) * rate);
    at = Date.now();
  }
  const duration = field(info, 'Duration'), caps = capabilities(request);
  const shuffleMode = field(info, 'ShuffleMode'), repeatMode = field(info, 'RepeatMode');
  const repeatNames = { 1: 'None', 2: 'Track', 3: 'List' };
  return JSON.stringify({
    t: 'media', app: parentBundle || ownBundle, exe,
    title: field(info, 'Title'), artist: field(info, 'Artist'), album: field(info, 'Album'),
    status: playing ? 'Playing' : 'Paused',
    dur: duration === null ? 0 : Math.round(Number(duration) * 1000), pos, at,
    next: caps[4] === true, prev: caps[5] === true,
    seek: caps[24] === true && duration !== null,
    shuffle: shuffleMode === 1 ? false : shuffleMode === 3 ? true : null,
    repeat: repeatNames[repeatMode] || null
  });
})()`;

const CONTROL_PREFIX = String.raw`
ObjC.import('Foundation');
$.NSBundle.bundleWithPath('/System/Library/PrivateFrameworks/MediaRemote.framework/').load;
ObjC.bindFunction('MRMediaRemoteSendCommand', ['bool', ['int', 'id']]);
ObjC.bindFunction('MRMediaRemoteSetElapsedTime', ['void', ['double']]);
ObjC.bindFunction('MRMediaRemoteSetShuffleMode', ['void', ['int']]);
ObjC.bindFunction('MRMediaRemoteSetRepeatMode', ['void', ['int']]);
`;
const SPOTIFY_EXTRA_SCRIPT = `
(function() {
  const app = Application('com.spotify.client');
  if (!app.running()) return '{}';
  const track = app.currentTrack;
  return JSON.stringify({
    shufflingEnabled: app.shufflingEnabled(), shuffling: app.shuffling(),
    repeatingEnabled: app.repeatingEnabled(), repeating: app.repeating(),
    trackName: track.name(), artworkUrl: track.artworkUrl()
  });
})()`;
const MUSIC_EXTRA_SCRIPT = `
(function() {
  const app = Application('com.apple.Music');
  if (!app.running()) return '{}';
  return JSON.stringify({
    shuffleEnabled: app.shuffleEnabled(), shuffleMode: String(app.shuffleMode()),
    songRepeat: String(app.songRepeat())
  });
})()`;

let mediaBusy = false, pollAgain = false;
let currentMedia = null, baseMedia = null, mediaKey = '';
let trackKey = '', coverTrack = '', coverTries = 0, coverBusy = false;
let coverPath, extraArtworkUrl = null, extraBusy = false, extraAt = 0;
let extraApp = '', extraModes = { shuffle: null, repeat: null };

const songKey = (m) => m?.app ? [m.app, m.title, m.artist, m.album].join('|') : '';
const isSpotify = (m) => /spotify/i.test(m?.app ?? '');
const isMusic = (m) => /apple\.music/i.test(m?.app ?? '') || m?.app === 'Music';

function emitCover(file) {
  if (file === coverPath) return;
  coverPath = file;
  emit({ t: 'cover', path: file });
}
function acceptMedia(incoming) {
  const appChanged = incoming.app !== extraApp;
  if (appChanged) {
    extraApp = incoming.app ?? '';
    extraModes = { shuffle: null, repeat: null };
    extraArtworkUrl = null;
    extraAt = 0;
  }
  const merged = incoming.app ? {
    ...incoming,
    shuffle: incoming.shuffle ?? extraModes.shuffle,
    repeat: incoming.repeat ?? extraModes.repeat,
  } : incoming;
  baseMedia = incoming.app ? incoming : null;
  currentMedia = merged.app ? merged : null;
  const key = JSON.stringify(merged);
  if (key !== mediaKey) {
    mediaKey = key;
    emit(merged);
  }
  const nextTrack = songKey(merged);
  if (nextTrack !== trackKey) {
    trackKey = nextTrack;
    coverTrack = nextTrack;
    coverTries = nextTrack ? 4 : 0;
    extraArtworkUrl = null;
    emitCover(null);
  }
  if (currentMedia) {
    maybeReadExtra();
    maybeCover();
  } else emitCover(null);
}

async function pollMedia() {
  if (shuttingDown || mediaBusy) { pollAgain = true; return; }
  mediaBusy = true;
  pollAgain = false;
  try {
    const output = await runJxa(MEDIA_SCRIPT);
    acceptMedia(JSON.parse(output));
  } catch (error) {
    if (!shuttingDown) emitError(`media: ${error?.message ?? error}`);
  } finally {
    mediaBusy = false;
    if (pollAgain && !shuttingDown) {
      pollAgain = false;
      void track(pollMedia(), 'media');
    }
  }
}

function maybeReadExtra() {
  if (!currentMedia || extraBusy || shuttingDown || Date.now() - extraAt < 1000) return;
  if (!isSpotify(currentMedia) && !isMusic(currentMedia)) return;
  const token = trackKey, app = currentMedia.app;
  extraBusy = true;
  extraAt = Date.now();
  const script = isSpotify(currentMedia) ? SPOTIFY_EXTRA_SCRIPT : MUSIC_EXTRA_SCRIPT;
  void track((async () => {
    try {
      const extra = JSON.parse(await runJxa(script));
      if (shuttingDown || app !== currentMedia?.app) return;
      if (isSpotify(currentMedia)) {
        extraModes = {
          shuffle: extra.shufflingEnabled ? Boolean(extra.shuffling) : null,
          repeat: extra.repeatingEnabled ? (extra.repeating ? 'List' : 'None') : null,
        };
      } else {
        const repeat = /one/i.test(extra.songRepeat) ? 'Track' : /all/i.test(extra.songRepeat) ? 'List' : /off/i.test(extra.songRepeat) ? 'None' : null;
        extraModes = { shuffle: typeof extra.shuffleEnabled === 'boolean' ? extra.shuffleEnabled : null, repeat };
      }
      if (token === trackKey && extra.trackName === currentMedia.title) extraArtworkUrl = extra.artworkUrl ?? null;
      if (baseMedia) acceptMedia(baseMedia);
    } catch (error) {
      if (!shuttingDown) emitError(`player details: ${error?.message ?? error}`);
    } finally {
      extraBusy = false;
    }
  })(), 'player details');
}

async function control(action, value) {
  let body = '';
  if (action === 'seek') body = `$.MRMediaRemoteSetElapsedTime(${Number(value) / 1000});`;
  else if (action === 'shuffle') body = `$.MRMediaRemoteSetShuffleMode(${value});`;
  else if (action === 'repeat') body = `$.MRMediaRemoteSetRepeatMode(${value});`;
  else {
    const ids = { play: 0, pause: 1, toggle: 2, next: 4, prev: 5 };
    if (!(action in ids)) throw new Error(`unknown control ${action}`);
    body = `if (!$.MRMediaRemoteSendCommand(${ids[action]}, $())) throw new Error(${JSON.stringify(`command ${action} rejected`)});`;
  }
  await runJxa(CONTROL_PREFIX + body + 'delay(0.35);');
  pollAgain = true;
  void track(pollMedia(), 'media');
}
let controlTail = Promise.resolve();
function queueControl(action, value) {
  const run = controlTail.then(() => control(action, value));
  controlTail = run.catch(() => {});
  void track(run, `control ${action}`);
}

async function launch(request) {
  const target = typeof request.path === 'string' && request.path ? request.path : 'spotify:';
  const args = /^[a-z][a-z0-9+.-]*\.[a-z0-9+.-]+$/i.test(target) && !target.includes('/')
    ? ['-b', target] : [target];
  try {
    await runProcess('/usr/bin/open', args, 5000);
    emit({ t: 'launched', ok: true });
  } catch (error) {
    emit({ t: 'launched', ok: false, m: error?.message ?? String(error) });
  }
}

async function httpRequest(request) {
  const controller = new AbortController();
  fetches.add(controller);
  const timer = setTimeout(() => controller.abort(), 10000);
  timer.unref();
  try {
    const url = new URL(request.url);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('only http/https is supported');
    const method = String(request.method || 'GET').toUpperCase();
    const response = await fetch(url, {
      method, headers: request.headers || {}, body: request.body,
      signal: controller.signal, redirect: 'follow',
    });
    emit({ t: 'http', id: String(request.id), status: response.status, body: await response.text() });
  } catch (error) {
    emit({ t: 'http', id: String(request.id), error: error?.message ?? String(error) });
  } finally {
    clearTimeout(timer);
    fetches.delete(controller);
  }
}

function imageExtension(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  return null;
}
async function cacheCover(bytes) {
  const extension = imageExtension(bytes);
  if (!extension || !bytes.length) return null;
  const name = createHash('sha256').update(bytes).digest('hex').slice(0, 24);
  const file = path.join(COVER_DIR, `${name}.${extension}`);
  await fsp.mkdir(COVER_DIR, { recursive: true });
  try { await fsp.writeFile(file, bytes, { flag: 'wx' }); } catch (error) { if (error?.code !== 'EEXIST') throw error; }
  const entries = await fsp.readdir(COVER_DIR, { withFileTypes: true });
  const covers = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/^[a-f0-9]{24}\.(png|jpg)$/.test(entry.name)) continue;
    const filePath = path.join(COVER_DIR, entry.name);
    const stat = await fsp.stat(filePath);
    covers.push({ filePath, at: stat.mtimeMs });
  }
  covers.sort((a, b) => b.at - a.at);
  await Promise.all(covers.slice(8).map(({ filePath }) => fsp.unlink(filePath).catch(() => {})));
  return file;
}
async function downloadCover(url) {
  const controller = new AbortController();
  fetches.add(controller);
  const timer = setTimeout(() => controller.abort(), 10000);
  timer.unref();
  try {
    const secure = new URL(url);
    if (secure.protocol === 'http:') secure.protocol = 'https:';
    if (secure.protocol !== 'https:') return null;
    const response = await fetch(secure, { signal: controller.signal });
    if (!response.ok) throw new Error(`artwork HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 25 * 1024 * 1024) throw new Error('artwork is too large');
    return await cacheCover(bytes);
  } finally {
    clearTimeout(timer);
    fetches.delete(controller);
  }
}
const asQuoted = (value) => `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
async function musicCover() {
  await fsp.mkdir(COVER_DIR, { recursive: true });
  const temporary = path.join(COVER_DIR, `.cover-${process.pid}-${randomUUID()}.tmp`);
  const script = `if application id "com.apple.Music" is running then
  tell application id "com.apple.Music"
    if not (exists current track) then return ""
    if (count of artworks of current track) is 0 then return ""
    set raw to raw data of artwork 1 of current track
    set fileRef to missing value
    try
      set fileRef to open for access POSIX file ${asQuoted(temporary)} with write permission
      set eof fileRef to 0
      write raw to fileRef
      close access fileRef
      return "ok"
    on error errMsg
      if fileRef is not missing value then
        try
          close access fileRef
        end try
      end if
      error errMsg
    end try
  end tell
end if
return ""`;
  try {
    if (!await runAppleScript(script, 6000)) return null;
    const bytes = await fsp.readFile(temporary);
    return await cacheCover(bytes);
  } finally {
    await fsp.unlink(temporary).catch(() => {});
  }
}
function maybeCover() {
  if (coverBusy || shuttingDown || !coverTrack || coverTries <= 0) return;
  const token = coverTrack, media = currentMedia;
  if (!media || songKey(media) !== token) return;
  const spotify = isSpotify(media), music = isMusic(media);
  if (!spotify && !music) { coverTries = 0; emitCover(null); return; }
  if (spotify && !extraArtworkUrl) return;
  coverBusy = true;
  coverTries--;
  void track((async () => {
    try {
      const file = spotify ? await downloadCover(extraArtworkUrl) : await musicCover();
      if (token === coverTrack && file) emitCover(file);
    } catch (error) {
      if (!shuttingDown && token === coverTrack) emitError(`cover: ${error?.message ?? error}`);
    } finally {
      coverBusy = false;
    }
  })(), 'cover');
}

const PLAYERS = {
  spotify: { bundle: 'com.spotify.client' },
  'com.spotify.client': { bundle: 'com.spotify.client' },
  applemusic: { bundle: 'com.apple.Music' },
  music: { bundle: 'com.apple.Music' },
  'com.apple.music': { bundle: 'com.apple.Music' },
};
const volumes = new Map();
let volumeTail = Promise.resolve(), fadeQueued = false;
function playerFor(proc) {
  return PLAYERS[String(proc ?? '').replace(/\.app$/i, '').toLowerCase()] ?? null;
}
function volumeState(proc) {
  const player = playerFor(proc);
  if (!player) return null;
  let state = volumes.get(player.bundle);
  if (!state) {
    state = { player, p: proc, original: null, held: null, fade: null };
    volumes.set(player.bundle, state);
  }
  state.p = proc;
  return state;
}
function queueVolume(operation) {
  volumeTail = volumeTail.then(operation).catch((error) => emitError(`volume: ${error?.message ?? error}`));
  return volumeTail;
}
async function readVolume(state) {
  const script = `if application id "${state.player.bundle}" is running then
  tell application id "${state.player.bundle}" to get sound volume
else
  return -1
end if`;
  const value = Number(await runAppleScript(script, 4000, true));
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value / 100 : null;
}
async function writeVolume(state, fraction) {
  const target = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
  const script = `if application id "${state.player.bundle}" is running then
  tell application id "${state.player.bundle}"
    set sound volume to ${target}
    return sound volume
  end tell
else
  return -1
end if`;
  const value = Number(await runAppleScript(script, 4000, true));
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value / 100 : null;
}
const volumeResult = (state, ok, value) => emit({ t: 'vol', p: state.p, ok, ...(value === undefined ? {} : { v: value }) });
async function startFade(state, to, ms = 600, restoring = false) {
  const current = await readVolume(state);
  if (current === null) { volumeResult(state, false); return; }
  if (state.original === null) state.original = current;
  state.fade = { from: current, to: Math.max(0, Math.min(1, to)), start: Date.now(), ms: Math.max(1, ms || 600), restoring };
}
async function stepFades() {
  for (const state of volumes.values()) {
    const fade = state.fade;
    if (!fade) continue;
    const u = Math.min(1, (Date.now() - fade.start) / fade.ms);
    const eased = u * u * (3 - 2 * u);
    const wanted = fade.from + (fade.to - fade.from) * eased;
    if (state.held !== null && Math.abs(state.held - wanted) < 0.005 && u < 1) continue;
    try {
      const actual = await writeVolume(state, wanted);
      if (actual === null) { state.fade = null; volumeResult(state, false); continue; }
      state.held = actual;
      if (u >= 1) {
        state.fade = null;
        if (fade.restoring) { state.original = null; state.held = null; }
        volumeResult(state, true, actual);
      }
    } catch (error) {
      state.fade = null;
      volumeResult(state, false);
      emitError(`volume ${state.p}: ${error?.message ?? error}`);
    }
  }
}
function scheduleFadeStep() {
  if (fadeQueued || shuttingDown) return;
  fadeQueued = true;
  void queueVolume(async () => {
    try { await stepFades(); } finally { fadeQueued = false; }
  });
}
async function restoreVolumes(ms = 600, immediate = false) {
  for (const state of volumes.values()) {
    if (state.original === null) continue;
    state.fade = null;
    try {
      const current = await readVolume(state);
      if (current === null) { volumeResult(state, false); continue; }
      if (state.held !== null && Math.abs(current - state.held) > 0.02) {
        state.original = null;
        state.held = null;
        continue;
      }
      if (immediate || ms <= 1) {
        const actual = await writeVolume(state, state.original);
        if (actual === null) { volumeResult(state, false); continue; }
        state.original = null;
        state.held = null;
        volumeResult(state, true, actual);
      } else await startFade(state, state.original, ms, true);
    } catch (error) {
      volumeResult(state, false);
      emitError(`volume ${state.p}: ${error?.message ?? error}`);
    }
  }
}
function handleVolume(request) {
  const state = volumeState(request.p);
  if (request.c === 'restore') {
    void queueVolume(() => restoreVolumes(Number(request.ms) || 600));
    return;
  }
  if (!state) { emit({ t: 'vol', p: request.p, ok: false }); return; }
  void queueVolume(async () => {
    if (request.c === 'getvol') {
      const current = await readVolume(state);
      if (current === null) volumeResult(state, false); else volumeResult(state, true, current);
      return;
    }
    if (request.c === 'vol') return startFade(state, Number(request.v) || 0, Number(request.ms) || 600);
    if (request.c === 'duck') {
      const current = await readVolume(state);
      if (current === null) { volumeResult(state, false); return; }
      const base = state.original ?? current;
      return startFade(state, base * (Number(request.f) || 0), Number(request.ms) || 600);
    }
  });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let beatWarned = false;
rl.on('line', (line) => {
  if (shuttingDown || !line.trim()) return;
  let request;
  try { request = JSON.parse(line); } catch (error) { emitError(`command: ${error.message}`); return; }
  try {
    switch (request.c) {
      case 'quit': void finish(); break;
      case 'play': case 'pause': case 'toggle': case 'next': case 'prev': queueControl(request.c); break;
      case 'seek': {
        const ms = Number(request.ms);
        if (!Number.isFinite(ms)) throw new Error('seek requires finite ms');
        queueControl('seek', Math.max(0, ms));
        break;
      }
      case 'mode': {
        if (typeof request.shuffle === 'boolean') queueControl('shuffle', request.shuffle ? 3 : 1);
        const repeats = { None: 1, Track: 2, List: 3 };
        if (Object.hasOwn(repeats, request.repeat)) queueControl('repeat', repeats[request.repeat]);
        break;
      }
      case 'launch': void track(launch(request), 'launch'); break;
      case 'http': void track(httpRequest(request), 'http'); break;
      case 'vol': case 'getvol': case 'duck': case 'restore': handleVolume(request); break;
      case 'beat':
        if (request.on && !beatWarned) {
          beatWarned = true;
          emit({ t: 'log', m: 'beat: unsupported on macOS; audio capture is not enabled' });
        }
        break;
      default: emitError(`command: unknown ${request.c}`);
    }
  } catch (error) { emitError(`command: ${error?.message ?? error}`); }
});
rl.on('close', () => { if (!shuttingDown) void finish(); });

const pollTimer = setInterval(() => void track(pollMedia(), 'media'), 500);
const fadeTimer = setInterval(() => {
  for (const state of volumes.values()) if (state.fade) { scheduleFadeStep(); break; }
}, 30);
pollTimer.unref();
fadeTimer.unref();

let finishPromise;
async function finish() {
  if (finishPromise) return finishPromise;
  shuttingDown = true;
  clearInterval(pollTimer);
  clearInterval(fadeTimer);
  rl.close();
  process.stdin.pause();
  finishPromise = (async () => {
    for (const controller of fetches) controller.abort();
    for (const child of children) if (!child.preserveOnShutdown) child.kill('SIGTERM');
    await Promise.allSettled([...pending]);
    await volumeTail;
    await queueVolume(() => restoreVolumes(0, true));
    for (const child of children) child.kill('SIGTERM');
    process.exitCode = 0;
  })().catch((error) => {
    emitError(`quit: ${error?.message ?? error}`);
    process.exitCode = 1;
  });
  void finishPromise.then(() => {
    const exit = () => process.exit(process.exitCode ?? 0);
    if (process.stdout.destroyed) exit(); else process.stdout.write('', exit);
  });
  return finishPromise;
}
process.on('SIGINT', () => { void finish(); });
process.on('SIGTERM', () => { void finish(); });

await fsp.mkdir(COVER_DIR, { recursive: true }).catch((error) => emitError(`cover: ${error.message}`));
emit({ t: 'ready', v: 1 });
void track(pollMedia(), 'media');
