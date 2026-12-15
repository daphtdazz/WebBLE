const {
  getHRMForTesting,
  parseHeartRateMeasurement,
  tidyHRMForTesting,
  waitForMeasurements,
} = (() => {

  // Reuse the chosen sensor across specs so the user only has to pick it once.
  let cachedDevice;

  async function getHRMForTesting() {
    let device = cachedDevice;
    if (device) {
      setNextAction('Reconnecting to heart rate monitor...');
      await device.gatt.connect();
      setNextAction('...');
    } else {
      // Same requestDevice() shape as the Google notifications sample, plus
      // battery_service since real-world HRM pages commonly also read that.
      device = await getConnectedDevice('Wear the heart rate monitor then Progress test', {
        filters: [{ services: ['heart_rate'] }],
        optionalServices: ['battery_service'],
      });
      cachedDevice = device;
    }
    const service = await device.gatt.getPrimaryService('heart_rate');
    const hrmChar = await service.getCharacteristic('heart_rate_measurement');
    return { device, service, hrmChar };
  }

  function tidyHRMForTesting() {
    if (cachedDevice) {
      cachedDevice.gatt.disconnect();
    }
    document.getElementById('test-events').innerHTML = '';
    setNextAction('done test');
  }

  // Parses a Heart Rate Measurement (0x2A37) value as per the Bluetooth
  // Heart Rate Service spec.
  function parseHeartRateMeasurement(dataView) {
    const flags = dataView.getUint8(0);
    const rate16Bits = flags & 0x1;
    const energyExpendedPresent = flags & 0x8;
    const rrIntervalsPresent = flags & 0x10;
    let index = 1;
    const result = {};
    if (rate16Bits) {
      result.heartRate = dataView.getUint16(index, /*littleEndian=*/ true);
      index += 2;
    } else {
      result.heartRate = dataView.getUint8(index);
      index += 1;
    }
    if (energyExpendedPresent) {
      result.energyExpended = dataView.getUint16(index, /*littleEndian=*/ true);
      index += 2;
    }
    if (rrIntervalsPresent) {
      result.rrIntervals = [];
      for (; index + 1 < dataView.byteLength; index += 2) {
        result.rrIntervals.push(dataView.getUint16(index, /*littleEndian=*/ true));
      }
    }
    return result;
  }

  // Resolves with the received measurements once `count` have arrived, or
  // rejects if they don't arrive within `timeoutMs`.
  function waitForMeasurements(measurements, count, timeoutMs) {
    return new Promise((resolve, reject) => {
      const start = Date.now();
      const poll = () => {
        if (measurements.length >= count) {
          resolve(measurements);
        } else if (Date.now() - start > timeoutMs) {
          reject(new Error(
            `Only received ${measurements.length} of ${count} heart rate ` +
            `notifications in ${timeoutMs}ms`
          ));
        } else {
          setTimeout(poll, 100);
        }
      };
      poll();
    });
  }

  return {
    getHRMForTesting, parseHeartRateMeasurement, tidyHRMForTesting, waitForMeasurements
  };
})();
