/*jslint
        browser
*/
/*global
        Event, nslog, uk, window
*/
//  Copyright 2016-2017 Paul Theriault and David Park. All rights reserved.
//
//  Licensed under the Apache License, Version 2.0 (the "License");
//  you may not use this file except in compliance with the License.
//  You may obtain a copy of the License at
//
//  http://www.apache.org/licenses/LICENSE-2.0
//
//  Unless required by applicable law or agreed to in writing, software
//  distributed under the License is distributed on an "AS IS" BASIS,
//  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
//  See the License for the specific language governing permissions and
//  limitations under the License.
// adapted from chrome app polyfill https://github.com/WebBluetoothCG/chrome-app-polyfill

(function () {
  'use strict';

  const wb = uk.co.greenparksoftware.wb;
  const wbutils = uk.co.greenparksoftware.wbutils;
  nslog('Initialize web bluetooth runtime');

  if (navigator.bluetooth) {
    // already exists, don't polyfill
    nslog('navigator.bluetooth already exists, skipping polyfill');
    return;
  }

  let native;

  nslog('Create BluetoothGATTDescriptor');
  function BluetoothGATTDescriptor(characteristic, uuid) {
    wbutils.defineROProperties(this, {characteristic: characteristic, uuid: uuid});
  }

  BluetoothGATTDescriptor.prototype = {
    get writableAuxiliaries() {
      return this.value;
    },
    readValue: function () {
      throw new Error('Not implemented');
    },
    writeValue: function () {
      throw new Error('Not implemented');
    }
  };

  nslog('Create bluetooth');
  let bluetooth = {};

  // MARK: - Global bluetooth functions
  bluetooth.requestDevice = async function (requestDeviceOptions) {
    if (!requestDeviceOptions) {
      throw new TypeError('requestDeviceOptions not provided');
    }
    let acceptAllDevices = requestDeviceOptions.acceptAllDevices;
    let filters = requestDeviceOptions.filters;
    // Native only uses these to find devices that are already connected to the system, since
    // iOS will only list those if we give it services to match on.
    let optionalServices = Array.prototype.map.call(
      requestDeviceOptions.optionalServices || [],
      (service) => window.BluetoothUUID.getService(service)
    );
    let requestDevicePromise;
    if (acceptAllDevices) {
      if (filters && filters.length > 0) {
        throw new TypeError('acceptAllDevices was true but filters was not empty');
      }
      requestDevicePromise = native.sendMessage(
        'requestDevice', {data: {acceptAllDevices: true, optionalServices}}
      );
    } else {
      if (!filters || filters.length === 0) {
        throw new TypeError('No filters provided and acceptAllDevices not set');
      }
      try {
        filters = Array.prototype.map.call(filters, wbutils.canonicaliseFilter);
      } catch (e) {
        return Promise.reject(e);
      }
      let validatedDeviceOptions = {};
      validatedDeviceOptions.filters = filters;
      validatedDeviceOptions.optionalServices = optionalServices;
      requestDevicePromise = native.sendMessage(
        'requestDevice',
        {data: validatedDeviceOptions}
      );
    }

    try {
      return new wb.BluetoothDevice(await requestDevicePromise);
    } catch (error) {
      if (error === 'User cancelled') {
        throw new DOMException('User cancelled', 'NotFoundError');
      }
      throw error;
    }
  };

  bluetooth.getAvailability = async function () {
    // Referring to the steps in https://webbluetoothcg.github.io/web-bluetooth/#availability
    // 1. document.featurePolicy not implemented in WebKit as of September 2023, so skip
    // 2. "If the user has configured the UA to return a particular answer" – WebBLE can't be
    // configured itself to disallow bluetooth, but it can be disabled in Settings on iOS, so we
    // need to ask native for that information.
    // 3. Is return "true" if we have a radio: we always have a bluetooth radio on iOS so skip.

    return await native.sendMessage('getAvailability');
  }

  // MARK: - BluetoothEvent
  function BluetoothEvent(type, target) {
    wbutils.defineROProperties(this, {type, target, srcElement: target});
  }
  BluetoothEvent.prototype = {
    prototype: Event.prototype,
    constructor: BluetoothEvent
  };
  wb.BluetoothEvent = BluetoothEvent;

  //
  // ===== Communication with Native =====
  //
  native = {
    messageCount: 0,

    getTransactionID: function () {
      // Used for debugging only now since all javascript -> native
      // transactions are now handled by WKScriptMessageHandlerWithReply
      return ++this.messageCount;
    },
    sendMessage: async function (type, sendMessageParms) {
      let message;
      if (type === undefined) {
        throw new Error('CallRemote should never be called without a type!');
      }
      const realmID = uk.co.greenparksoftware.realmID;
      if (!realmID) {
        throw new Error('No realm yet configured');
      }

      sendMessageParms = sendMessageParms || {};
      let data = sendMessageParms.data || {};
      let callbackID = sendMessageParms.callbackID || this.getTransactionID();
      message = { type, data, callbackID, realmID };

      nslog(`${type} ${callbackID}`);
      
      try {
        const response = await window.webkit.messageHandlers.bluetooth.postMessage(message);
        nslog(`${type} ${callbackID} success`);
        return response;
      } catch (error) {
        nslog(`${type} ${callbackID} failure ${error}`);
        throw error;
      }
    },
    // of shape {deviceId: BluetoothDevice}
    devicesBeingNotified: {},
    registerDeviceForNotifications: function (device) {
      let did = device.id;
      if (native.devicesBeingNotified[did] === undefined) {
        native.devicesBeingNotified[did] = [];
      }
      let devs = native.devicesBeingNotified[did];
      devs.forEach(function (dev) {
        if (dev === device) {
          throw new Error('Device already registered for notifications');
        }
      });
      nslog(`Register device ${did} for notifications`);
      devs.push(device);
    },
    unregisterDeviceForNotifications: function (device) {
      let did = device.id;
      if (native.devicesBeingNotified[did] === undefined) {
        return;
      }
      let devs = native.devicesBeingNotified[did];
      let ii;
      for (ii = 0; ii < devs.length; ii += 1) {
        if (devs[ii] === device) {
          devs.splice(ii, 1);
          return;
        }
      }
    },
    receiveDeviceDisconnectEvent: function (deviceId) {
      nslog(`${deviceId} disconnected`);
      let devices = native.devicesBeingNotified[deviceId];
      if (devices !== undefined) {
        devices.forEach(function (device) {
          device.handleSpontaneousDisconnectEvent();
          native.unregisterDeviceForNotifications(device);
        });
      }
      native.characteristicsBeingNotified[deviceId] = undefined;
    },
    // shape: {deviceUUID: {characteristicUUID: [BluetoothRemoteGATTCharacteristic]}}
    // Note that this assumes that the IDs of the devices only come from native and we don't touch
    // them, so it doesn't matter what they are (although they will be UUIDs) or what case they are.
    characteristicsBeingNotified: {},
    registerCharacteristicForNotifications: function (characteristic) {

      let did = characteristic.service.device.id;
      let cid = characteristic.uuid;
      nslog(`Registering char UUID ${cid} on device ${did}`);

      if (native.characteristicsBeingNotified[did] === undefined) {
        native.characteristicsBeingNotified[did] = {};
      }
      let chars = native.characteristicsBeingNotified[did];
      if (chars[cid] === undefined) {
        chars[cid] = [];
      }
      chars[cid].push(characteristic);
    },
    receiveCharacteristicValueNotification: function (deviceId, cname, data) {
      nslog('receiveCharacteristicValueNotification');
      const cid = window.BluetoothUUID.getCharacteristic(cname);
      let devChars = native.characteristicsBeingNotified[deviceId];
      let chars = devChars && devChars[cid];
      if (chars === undefined) {
        nslog(
          'Unexpected characteristic value notification for device ' +
          `${deviceId} and characteristic ${cid}`
        );

        return;
      }
      nslog('<-- char val notification', cid, data);
      chars.forEach(function (char) {
        char.value = data;
        char.dispatchEvent(new BluetoothEvent('characteristicvaluechanged', char));
      });
    },
    enableBluetooth: function () {
      // weirdly this can get overwritten, so add a way to enable it.
      navigator.bluetooth = bluetooth;
    },
    // defeat the linter's "out of scope" warnings for not yet defined functions
    BluetoothRemoteGATTCharacteristic: wb.BluetoothRemoteGATTCharacteristic,
    BluetoothRemoteGATTServer: wb.BluetoothRemoteGATTServer,
    BluetoothRemoteGATTService: wb.BluetoothRemoteGATTService,
    BluetoothEvent: BluetoothEvent
  };
  wb.native = native;

  // MARK: - Exposed interfaces
  window.BluetoothRemoteGATTCharacteristic = wb.BluetoothRemoteGATTCharacteristic;
  window.BluetoothRemoteGATTServer = wb.BluetoothRemoteGATTServer;
  window.BluetoothRemoteGATTService = wb.BluetoothRemoteGATTService;
  window.BluetoothDevice = wb.BluetoothDevice;
  window.iOSNativeAPI = native;
  window.receiveDeviceDisconnectEvent = native.receiveDeviceDisconnectEvent;
  window.receiveCharacteristicValueNotification = native.receiveCharacteristicValueNotification;

  nslog('call enableBluetooth!');
  native.enableBluetooth();

  // MARK: - Patches
  // Patch window.open so it doesn't attempt to open in a separate window or tab ever.
  function open(location) {
    window.location = location;
  }
  window.open = open;
  nslog('WBPolyfill complete');
}());
