// What a browser would give Effect, evaluated before the application bundle.
//
// Rust installs `__native` first: `log(level, message)`, `now()`,
// `commit(json)`, `call(name, json)` for synchronous host calls and
// `start(name, id, json)` for asynchronous ones. This file hides it behind
// `__runtime`, the object the event loop and `effect-gpui` talk to.

(function (g) {
  "use strict";
  var native = g.__native;
  delete g.__native;

  // -------------------------------------------------------------------------
  // console

  function show(value) {
    if (typeof value === "string") return value;

    if (value instanceof Error)
      return value.stack ? value.name + ": " + value.message + "\n" + value.stack : String(value);

    try {
      var json = JSON.stringify(value);
      return json === undefined ? String(value) : json;
    } catch {
      return String(value);
    }
  }

  function logger(level) {
    return function () {
      var parts = [];
      for (var i = 0; i < arguments.length; i++) parts.push(show(arguments[i]));
      native.log(level, parts.join(" "));
    };
  }

  g.console = {
    log: logger("info"),
    info: logger("info"),
    debug: logger("debug"),
    trace: logger("debug"),
    warn: logger("warn"),
    error: logger("error"),
    table: logger("info"),
    group: function () {},
    groupCollapsed: function () {},
    groupEnd: function () {},
    time: function () {},
    timeEnd: function () {},
    assert: function (ok) {
      if (!ok)
        logger("error").apply(null, ["Assertion failed"].concat([].slice.call(arguments, 1)));
    },
  };

  g.performance = { now: native.now, timeOrigin: Date.now() - native.now() };

  // -------------------------------------------------------------------------
  // Timers: a binary heap the event loop runs through `runTimers`.

  var heap = [];
  var timers = new Map();
  var nextTimer = 1;
  var order = 0;

  function before(a, b) {
    return a.at < b.at || (a.at === b.at && a.order < b.order);
  }

  function siftUp(i) {
    while (i > 0) {
      var parent = (i - 1) >> 1;

      if (!before(heap[i], heap[parent])) return;

      var swap = heap[i];
      heap[i] = heap[parent];
      heap[parent] = swap;
      i = parent;
    }
  }

  function siftDown(i) {
    for (;;) {
      var left = 2 * i + 1;
      var right = left + 1;
      var least = i;

      if (left < heap.length && before(heap[left], heap[least])) least = left;
      if (right < heap.length && before(heap[right], heap[least])) least = right;
      if (least === i) return;

      var swap = heap[i];
      heap[i] = heap[least];
      heap[least] = swap;
      i = least;
    }
  }

  function push(timer) {
    heap.push(timer);
    siftUp(heap.length - 1);
  }

  function pop() {
    var top = heap[0];
    var last = heap.pop();

    if (heap.length > 0) {
      heap[0] = last;
      siftDown(0);
    }

    return top;
  }

  function schedule(fn, ms, args, repeat) {
    if (typeof fn !== "function") throw new TypeError("The timer callback must be a function");

    var delay = Math.max(0, Number(ms) || 0);
    var timer = {
      id: nextTimer++,
      at: native.now() + delay,
      order: order++,
      fn: fn,
      args: args,
      every: repeat ? Math.max(1, delay) : 0,
    };
    timers.set(timer.id, timer);
    push(timer);

    return timer.id;
  }

  function clear(id) {
    var timer = timers.get(id);
    if (timer === undefined) return;

    timer.fn = null;
    timers.delete(id);
  }

  g.setTimeout = function (fn, ms) {
    return schedule(fn, ms, [].slice.call(arguments, 2), false);
  };

  g.setInterval = function (fn, ms) {
    return schedule(fn, ms, [].slice.call(arguments, 2), true);
  };

  g.setImmediate = function (fn) {
    return schedule(fn, 0, [].slice.call(arguments, 1), false);
  };

  g.clearTimeout = g.clearInterval = g.clearImmediate = clear;

  g.queueMicrotask =
    g.queueMicrotask ||
    function (fn) {
      Promise.resolve().then(fn);
    };

  // Runs at most one due timer, so the microtasks it queues settle before the
  // next, as in a browser. Answers 0 when it ran one, else the next deadline,
  // or -1 with no timer left.
  function runTimers(now) {
    while (heap.length > 0 && heap[0].at <= now) {
      var timer = pop();

      if (timer.fn === null) continue;

      if (timer.every > 0) {
        timer.at = Math.max(timer.at + timer.every, now);
        timer.order = order++;
        push(timer);
      } else {
        timers.delete(timer.id);
      }

      try {
        timer.fn.apply(undefined, timer.args);
      } catch (error) {
        g.console.error("Uncaught error in a timer:", error);
      }

      return 0;
    }

    while (heap.length > 0 && heap[0].fn === null) pop();
    return heap.length > 0 ? heap[0].at : -1;
  }

  // -------------------------------------------------------------------------
  // UTF-8 TextEncoder and TextDecoder. QuickJS has neither, and Effect makes
  // codecs while its modules load.

  function TextEncoder() {}

  TextEncoder.prototype.encoding = "utf-8";

  TextEncoder.prototype.encode = function (input) {
    var s = input === undefined ? "" : String(input);
    var out = [];

    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);

      if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) {
        var d = s.charCodeAt(i + 1);

        if (d >= 0xdc00 && d < 0xe000) {
          c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
          i++;
        } else c = 0xfffd;
      } else if (c >= 0xd800 && c < 0xe000) c = 0xfffd;

      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else
        out.push(
          0xf0 | (c >> 18),
          0x80 | ((c >> 12) & 63),
          0x80 | ((c >> 6) & 63),
          0x80 | (c & 63),
        );
    }

    return new Uint8Array(out);
  };

  TextEncoder.prototype.encodeInto = function (input, dest) {
    var bytes = this.encode(input);
    var n = Math.min(bytes.length, dest.length);
    dest.set(bytes.subarray(0, n));

    return { read: String(input).length, written: n };
  };

  function TextDecoder(label) {
    if (label !== undefined && !/^utf-?8$/i.test(String(label)))
      throw new RangeError("Only UTF-8 is supported");
  }

  TextDecoder.prototype.encoding = "utf-8";

  TextDecoder.prototype.decode = function (input) {
    if (input === undefined) return "";

    var b =
      input instanceof Uint8Array
        ? input
        : ArrayBuffer.isView(input)
          ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
          : new Uint8Array(input);
    var s = "";
    var i = 0;

    while (i < b.length) {
      var c = b[i++];
      var n = 0;

      if (c >= 0xf0 && c < 0xf8) {
        n = 3;
        c &= 7;
      } else if (c >= 0xe0 && c < 0xf0) {
        n = 2;
        c &= 15;
      } else if (c >= 0xc0 && c < 0xe0) {
        n = 1;
        c &= 31;
      } else if (c >= 0x80) {
        s += "�";
        continue;
      }

      for (var k = 0; k < n; k++) {
        if (i >= b.length || (b[i] & 0xc0) !== 0x80) {
          c = 0xfffd;
          break;
        }

        c = (c << 6) | (b[i++] & 63);
      }

      if (c >= 0x10000) {
        c -= 0x10000;
        s += String.fromCharCode(0xd800 + (c >> 10), 0xdc00 + (c & 1023));
      } else s += String.fromCharCode(c);
    }

    return s;
  };

  g.TextEncoder = g.TextEncoder || TextEncoder;
  g.TextDecoder = g.TextDecoder || TextDecoder;

  // -------------------------------------------------------------------------
  // Base64, used for binary HTTP bodies.

  var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var lookup = {};
  for (var a = 0; a < alphabet.length; a++) lookup[alphabet.charAt(a)] = a;

  function toBase64(bytes) {
    var out = "";

    for (var i = 0; i < bytes.length; i += 3) {
      var n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
      out += alphabet.charAt((n >> 18) & 63) + alphabet.charAt((n >> 12) & 63);
      out += i + 1 < bytes.length ? alphabet.charAt((n >> 6) & 63) : "=";
      out += i + 2 < bytes.length ? alphabet.charAt(n & 63) : "=";
    }

    return out;
  }

  function fromBase64(text) {
    var clean = text.replace(/[^A-Za-z0-9+/]/g, "");
    var out = new Uint8Array(Math.floor((clean.length * 3) / 4));
    var o = 0;

    for (var i = 0; i < clean.length; i += 4) {
      var n =
        (lookup[clean.charAt(i)] << 18) |
        (lookup[clean.charAt(i + 1)] << 12) |
        ((lookup[clean.charAt(i + 2)] || 0) << 6) |
        (lookup[clean.charAt(i + 3)] || 0);
      out[o++] = (n >> 16) & 255;

      if (i + 2 < clean.length) out[o++] = (n >> 8) & 255;
      if (i + 3 < clean.length) out[o++] = n & 255;
    }

    return out.subarray(0, o);
  }

  g.btoa =
    g.btoa ||
    function (s) {
      var bytes = new Uint8Array(s.length);
      for (var i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i) & 255;
      return toBase64(bytes);
    };

  g.atob =
    g.atob ||
    function (s) {
      var bytes = fromBase64(String(s));
      var out = "";
      for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);

      return out;
    };

  // -------------------------------------------------------------------------
  // crypto: random values from the host, enough for UUIDs and ids.

  g.crypto = g.crypto || {
    getRandomValues: function (array) {
      var bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);

      // The Web API's limit, which the host enforces too.
      if (bytes.length > 65536) {
        var error = new Error(
          "getRandomValues fills at most 65536 bytes, not " + bytes.length + ".",
        );
        error.name = "QuotaExceededError";
        throw error;
      }

      var random = fromBase64(call("crypto.random", bytes.length));
      bytes.set(random);

      return array;
    },
    randomUUID: function () {
      var b = g.crypto.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 15) | 64;
      b[8] = (b[8] & 63) | 128;
      var hex = "";

      for (var i = 0; i < 16; i++) {
        hex += (b[i] + 256).toString(16).slice(1);
        if (i === 3 || i === 5 || i === 7 || i === 9) hex += "-";
      }

      return hex;
    },
  };

  // -------------------------------------------------------------------------
  // Host calls

  function call(name, value) {
    var reply = native.call(name, JSON.stringify(value === undefined ? null : value));
    return reply === undefined || reply === "" ? undefined : JSON.parse(reply);
  }

  var pending = new Map();
  var nextCall = 1;

  function start(name, value) {
    return new Promise(function (resolve, reject) {
      var id = nextCall++;
      pending.set(id, { resolve: resolve, reject: reject });

      try {
        native.start(name, id, JSON.stringify(value === undefined ? null : value));
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  }

  function settle(id, ok, json) {
    var call = pending.get(id);
    if (call === undefined) return;

    pending.delete(id);
    var value = json === "" ? undefined : JSON.parse(json);

    if (ok) call.resolve(value);
    else call.reject(new Error(typeof value === "string" ? value : show(value)));
  }

  // -------------------------------------------------------------------------
  // fetch: Headers, Response and a fetch that runs the request in Rust.

  function Headers(init) {
    this._map = new Map();
    if (init === undefined || init === null) return;

    if (init instanceof Headers) {
      init.forEach(function (value, key) {
        this.append(key, value);
      }, this);
    } else if (typeof init[Symbol.iterator] === "function") {
      for (var pair of init) this.append(pair[0], pair[1]);
    } else {
      for (var key of Object.keys(init)) this.append(key, init[key]);
    }
  }

  Headers.prototype = {
    append: function (key, value) {
      var name = String(key).toLowerCase();
      var current = this._map.get(name);
      this._map.set(name, current === undefined ? String(value) : current + ", " + String(value));
    },
    set: function (key, value) {
      this._map.set(String(key).toLowerCase(), String(value));
    },
    get: function (key) {
      var value = this._map.get(String(key).toLowerCase());
      return value === undefined ? null : value;
    },
    has: function (key) {
      return this._map.has(String(key).toLowerCase());
    },
    delete: function (key) {
      this._map.delete(String(key).toLowerCase());
    },
    forEach: function (fn, self) {
      this._map.forEach(function (value, key) {
        fn.call(self, value, key, this);
      }, this);
    },
    keys: function () {
      return this._map.keys();
    },
    values: function () {
      return this._map.values();
    },
    entries: function () {
      return this._map.entries();
    },
    getSetCookie: function () {
      var value = this._map.get("set-cookie");
      return value === undefined ? [] : [value];
    },
  };

  Headers.prototype[Symbol.iterator] = Headers.prototype.entries;

  function bytesOf(body) {
    if (body === undefined || body === null) return null;
    if (typeof body === "string") return new TextEncoder().encode(body);
    if (body instanceof ArrayBuffer) return new Uint8Array(body);

    if (ArrayBuffer.isView(body))
      return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);

    if (body instanceof g.URLSearchParams) return new TextEncoder().encode(body.toString());
    throw new TypeError("Unsupported fetch body");
  }

  function Response(body, init) {
    init = init || {};
    this._bytes = bytesOf(body) || new Uint8Array(0);
    this.status = init.status === undefined ? 200 : init.status;
    this.statusText = init.statusText || "";
    this.ok = this.status >= 200 && this.status < 300;
    this.headers = new Headers(init.headers);
    this.url = init.url || "";
    this.redirected = false;
    this.type = "basic";
    this.body = null;
    this.bodyUsed = false;
  }

  Response.prototype = {
    arrayBuffer: function () {
      this.bodyUsed = true;
      var bytes = this._bytes;

      return Promise.resolve(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      );
    },
    bytes: function () {
      this.bodyUsed = true;
      return Promise.resolve(this._bytes.slice());
    },
    text: function () {
      this.bodyUsed = true;
      return Promise.resolve(new TextDecoder().decode(this._bytes));
    },
    json: function () {
      return this.text().then(JSON.parse);
    },
    clone: function () {
      return new Response(this._bytes.slice(), this);
    },
  };

  g.Headers = g.Headers || Headers;
  g.Response = g.Response || Response;

  g.fetch = function (input, init) {
    init = init || {};
    var url = typeof input === "string" ? input : input instanceof g.URL ? input.href : input.url;
    var signal = init.signal;

    if (signal && signal.aborted) return Promise.reject(signal.reason);

    var headers = [];

    new Headers(init.headers).forEach(function (value, key) {
      headers.push([key, value]);
    });

    var bytes = bytesOf(init.body);
    var request = start("http.fetch", {
      url: String(url),
      method: String(init.method || "GET").toUpperCase(),
      headers: headers,
      body: bytes === null ? null : toBase64(bytes),
    }).then(function (reply) {
      return new Response(fromBase64(reply.body), {
        status: reply.status,
        statusText: reply.statusText,
        headers: reply.headers,
        url: reply.url,
      });
    });

    if (!signal) return request;

    return new Promise(function (resolve, reject) {
      signal.addEventListener("abort", function () {
        reject(signal.reason);
      });

      request.then(resolve, reject);
    });
  };

  // -------------------------------------------------------------------------
  // The runtime object the event loop and effect-gpui use.

  var listeners = new Set();

  g.__runtime = {
    native: true,
    session: native.session,
    async boot(evaluated) {
      await evaluated;
      const app = g.__runtime.app;

      if (!app)
        throw new Error(
          "The bundle did not register an application. Default-export `app(...)` from the entry.",
        );

      if (!app.disposed) await app.start();
    },
    runTimers: runTimers,
    settle: settle,
    call: call,
    start: start,
    commit: native.commit,
    // Desktop and window events pushed from Rust.
    event: function (json) {
      var event = JSON.parse(json);

      listeners.forEach(function (listener) {
        try {
          listener(event);
        } catch (error) {
          g.console.error("Uncaught error in an event listener:", error);
        }
      });
    },
    listen: function (listener) {
      listeners.add(listener);

      return function () {
        listeners.delete(listener);
      };
    },
    // Set by effect-gpui when the application module registers itself.
    app: undefined,
  };
})(globalThis);
