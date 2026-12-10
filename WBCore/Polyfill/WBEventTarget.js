/*jslint
    browser
*/
/*global
    Event, uk, window
*/
//
// We need an EventTarget implementation. This one nicked wholesale from
// https://developer.mozilla.org/en-US/docs/Web/API/EventTarget
//
(function () {
  'use strict';
  const wbutils = uk.co.greenparksoftware.wbutils;

  window.nslog('Build EventTarget');
  wbutils.EventTarget = function () {
    this.listeners = {};
    // type -> {callback, listener} for the `on<type>` event handler attributes.
    this.eventHandlers = {};
  };

  // Define `on<type>` event handler attributes on `target.prototype`, following
  // https://html.spec.whatwg.org/multipage/webappapis.html#event-handler-attributes
  // The first time a handler is set to a function, a wrapper listener is added to
  // the listener list, so it is called in order with those registered via
  // addEventListener. Setting a different function reuses the same slot; setting
  // null removes it, so a subsequent function is added at the end of the list.
  //
  // This must be called after wbutils.mixin(), since mixin copies values rather
  // than property descriptors.
  wbutils.EventTarget.defineEventHandlerAttributes = function (target, types) {
    types.forEach(function (type) {
      Object.defineProperty(target.prototype, `on${type}`, {
        configurable: true,
        enumerable: true,
        get: function () {
          const handler = this.eventHandlers[type];
          return handler === undefined ? null : handler.callback;
        },
        set: function (callback) {
          let handler = this.eventHandlers[type];
          if (typeof callback !== 'function') {
            if (handler !== undefined) {
              this.removeEventListener(type, handler.listener);
              delete this.eventHandlers[type];
            }
            return;
          }
          if (handler !== undefined) {
            handler.callback = callback;
            return;
          }
          handler = {callback: callback};
          handler.listener = function (event) {
            return handler.callback.call(this, event);
          };
          this.eventHandlers[type] = handler;
          this.addEventListener(type, handler.listener);
        }
      });
    });
  };

  wbutils.EventTarget.prototype = {
    addEventListener: function (type, callback) {
      if (this.listeners[type] === undefined) {
        this.listeners[type] = [];
      }
      this.listeners[type].push(callback);
    },
    removeEventListener: function (type, callback) {
      let stack = this.listeners[type];
      if (stack === undefined) {
        return;
      }
      let l = stack.length;
      let ii;
      for (ii = 0; ii < l; ii += 1) {
        if (stack[ii] === callback) {
          stack.splice(ii, 1);
          return this.removeEventListener(type, callback);
        }
      }
    },
    dispatchEvent: function (event) {
      let stack = this.listeners[event.type];
      if (stack === undefined) {
        return;
      }
      event.currentTarget = this;
      // Iterate over a copy so listeners (un)registered during dispatch don't
      // disturb this dispatch.
      stack.slice().forEach((cb) => {
        try {
          if (cb.handleEvent) {
            cb.handleEvent(event);
          } else {
            cb.call(this, event);
          }
        } catch (e) {
          console.error(`Exception dispatching to callback ${cb}: ${e}`);
        }
      });
    },
  };
})();

