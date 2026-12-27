/* Optional webxdc realtime channel for live (never stored) reasoning text. */
(function (root) {
  'use strict';

  var SCOPE = 'dsh-dc-rt';
  var DEFAULTS = {
    helloRetryMs: 2000,
    connectTimeoutMs: 20000,
    pingMs: 4000,
    staleMs: 12000,
    watchdogMs: 1000
  };

  /**
   * @param options - {host?, onChange?, onThinking?, timing?, makeNonce?, now?}
   *   onChange(phase, reason) is called with 'disabled' | 'unsupported' |
   *   'waiting' | 'connecting' | 'connected' | 'fallback'.
   *   onThinking(frame) receives only bot→app 'think' frames.
   *   onSnapshot(payload) receives bot→app 'snap' payloads (ephemeral state
   *   snapshots that must not be saved).
   */
  function createRealtime(options) {
    options = options || {};
    var onChange = typeof options.onChange === 'function' ? options.onChange : function () {};
    var onThinking = typeof options.onThinking === 'function' ? options.onThinking : function () {};
    var onSnapshot = typeof options.onSnapshot === 'function' ? options.onSnapshot : function () {};
    var timing = {};
    for (var k in DEFAULTS) if (Object.prototype.hasOwnProperty.call(DEFAULTS, k)) timing[k] = DEFAULTS[k];
    if (options.timing) for (var tk in timing) if (options.timing[tk] !== undefined) timing[tk] = options.timing[tk];
    var now = typeof options.now === 'function' ? options.now : function () { return Date.now(); };
    var makeNonce = typeof options.makeNonce === 'function' ? options.makeNonce : function () {
      return String(now().toString(36)) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    };
    var encoder = root.TextEncoder ? new root.TextEncoder() : null;
    var decoder = root.TextDecoder ? new root.TextDecoder() : null;

    var enabled = false;
    var visible = true;
    var phase = 'disabled';
    var reason = '';
    var channel = null;
    var nonce = '';
    var lastPong = 0;
    var timers = { hello: null, deadline: null, ping: null, watch: null };

    function encode(value) {
      if (encoder === null) throw new Error('TextEncoder unavailable');
      return encoder.encode(JSON.stringify(value));
    }

    function decode(data) {
      if (decoder === null) return null;
      var bytes = null;
      if (data instanceof Uint8Array) bytes = data;
      else if (Array.isArray(data)) bytes = Uint8Array.from(data);
      else if (data && data.buffer && typeof data.byteLength === 'number') bytes = new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength);
      if (bytes === null || bytes.length === 0) return null;
      try {
        var value = JSON.parse(decoder.decode(bytes));
        if (!value || value.v !== 1 || value.scope !== SCOPE) return null;
        return value;
      } catch (e) {
        return null;
      }
    }

    function setPhase(next, why) {
      phase = next;
      reason = why || '';
      onChange(phase, reason);
    }

    function clearTimer(key) {
      if (timers[key] !== null) {
        clearTimeout(timers[key]);
        clearInterval(timers[key]);
        timers[key] = null;
      }
    }

    function clearTimers() {
      clearTimer('hello');
      clearTimer('deadline');
      clearTimer('ping');
      clearTimer('watch');
    }

    function closeChannel() {
      clearTimers();
      var old = channel;
      channel = null;
      if (old && typeof old.leave === 'function') {
        try { old.leave(); } catch (e) { /* already gone */ }
      }
    }

    function sayBye() {
      if (!channel || !nonce) return;
      try { channel.send(encode({ v: 1, scope: SCOPE, rt: 'bye', nonce: nonce })); } catch (e) { /* best effort */ }
    }

    function fallback(why) {
      closeChannel();
      nonce = '';
      setPhase('fallback', why || 'unavailable');
    }

    function send(frame) {
      if (!channel) return false;
      try {
        channel.send(encode(frame));
        return true;
      } catch (e) {
        fallback('send-failed');
        return false;
      }
    }

    function sendHello() {
      if (phase !== 'connecting' || !channel) return false;
      return send({ v: 1, scope: SCOPE, rt: 'hello', nonce: nonce });
    }

    function startHeartbeat() {
      clearTimer('ping');
      clearTimer('watch');
      lastPong = now();
      timers.ping = setInterval(function () {
        if (phase === 'connected') send({ v: 1, scope: SCOPE, rt: 'ping', nonce: nonce });
      }, timing.pingMs);
      timers.watch = setInterval(function () {
        if (phase === 'connected' && now() - lastPong > timing.staleMs) fallback('heartbeat-timeout');
      }, timing.watchdogMs);
    }

    function handleData(data) {
      var frame = decode(data);
      if (!frame || typeof frame.rt !== 'string') return;
      if (frame.rt === 'ready' || frame.rt === 'pong') {
        if (frame.nonce !== nonce) return;
        if (frame.rt === 'ready') {
          if (phase !== 'connecting') return;
          clearTimer('hello');
          clearTimer('deadline');
          startHeartbeat();
          setPhase('connected');
          return;
        }
        if (phase === 'connected') lastPong = now();
        return;
      }
      if (frame.rt === 'think' && phase === 'connected') onThinking(frame);
      else if (frame.rt === 'snap' && phase === 'connected' && frame.payload) onSnapshot(frame.payload);
    }

    function start() {
      if (!enabled || !visible) return;
      if (phase === 'connected' || phase === 'connecting') return;
      closeChannel();
      nonce = '';
      /* Delta Chat injects webxdc.js into the page; it can appear after this
         controller was created, so feature-detect again on every attempt. */
      var host = options.host || root.webxdc || null;
      if (!host || typeof host.joinRealtimeChannel !== 'function') {
        setPhase('unsupported');
        return;
      }
      try {
        channel = host.joinRealtimeChannel();
        if (!channel || typeof channel.send !== 'function' || typeof channel.setListener !== 'function') throw new Error('realtime API is incomplete');
        channel.setListener(handleData);
      } catch (e) {
        channel = null;
        setPhase('fallback', 'unjoinable');
        return;
      }
      nonce = makeNonce();
      setPhase('connecting');
      if (!sendHello()) return;
      timers.hello = setInterval(sendHello, timing.helloRetryMs);
      timers.deadline = setTimeout(function () {
        if (phase === 'connecting') fallback('timeout');
      }, timing.connectTimeoutMs);
    }

    function stop(why, nextPhase) {
      if (channel) sayBye();
      closeChannel();
      nonce = '';
      if (phase !== nextPhase) setPhase(nextPhase, why);
    }

    function setEnabled(value) {
      value = value === true;
      if (enabled === value) {
        if (value && visible && phase !== 'connected' && phase !== 'connecting' && phase !== 'unsupported') start();
        return;
      }
      enabled = value;
      if (!enabled) {
        stop('disabled', 'disabled');
        return;
      }
      if (visible) start();
      else setPhase('waiting');
    }

    function setVisible(value) {
      value = value === true;
      if (visible === value) return;
      visible = value;
      if (!visible) {
        if (phase === 'connected' || phase === 'connecting' || phase === 'waiting') stop('hidden', enabled ? 'waiting' : 'disabled');
        return;
      }
      if (enabled && phase !== 'connected' && phase !== 'connecting' && phase !== 'unsupported') start();
    }

    function retry() {
      if (!enabled || !visible) return;
      if (phase === 'connected' || phase === 'connecting') return;
      start();
    }

    function destroy() {
      enabled = false;
      stop('destroyed', 'disabled');
    }

    return {
      setEnabled: setEnabled,
      setVisible: setVisible,
      retry: retry,
      destroy: destroy,
      getPhase: function () { return phase; },
      getReason: function () { return reason; },
      isEnabled: function () { return enabled; }
    };
  }

  root.DSHRealtime = { scope: SCOPE, create: createRealtime };
})(typeof window !== 'undefined' ? window : globalThis);
