// Regression tests for https://github.com/daphtdazz/WebBLE/issues/68, where a
// Coospo HW9 connects and startNotifications() resolves but no
// characteristicvaluechanged events are ever delivered.
describe('heart rate measurement notifications', function () {
  "use strict";

  const MEASUREMENT_COUNT = 3;
  // Sensors typically notify about once a second.
  const MEASUREMENT_TIMEOUT_MS = 15000;

  afterEach(tidyHRMForTesting);

  function recordMeasurements(hrmChar) {
    const measurements = [];
    const listener = (event) => {
      const value = event.target.value;
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      const measurement = parseHeartRateMeasurement(value);
      measurements.push(measurement);
      document.getElementById('test-events').innerHTML +=
        `<p>Received bytes: ${bytes} => ${JSON.stringify(measurement)}</p>`;
    };
    hrmChar.addEventListener('characteristicvaluechanged', listener);
    return { measurements, listener };
  }

  it('should deliver notifications after startNotifications()', async function () {
    // Mirrors the Google notifications sample flow from the issue exactly.
    const { hrmChar } = await getHRMForTesting();
    const { measurements } = recordMeasurements(hrmChar);

    const returnedChar = await hrmChar.startNotifications();
    expect(returnedChar).toBe(hrmChar);

    setNextAction(`Waiting for ${MEASUREMENT_COUNT} heart rate measurements...`);
    await waitForMeasurements(measurements, MEASUREMENT_COUNT, MEASUREMENT_TIMEOUT_MS);
    for (const measurement of measurements) {
      expect(measurement.heartRate).toBeGreaterThanOrEqual(0);
    }
  }, 120000);

  it('should deliver notifications to the oncharacteristicvaluechanged handler', async function () {
    const { hrmChar } = await getHRMForTesting();
    const measurements = [];
    hrmChar.oncharacteristicvaluechanged = (event) => {
      measurements.push(parseHeartRateMeasurement(event.target.value));
    };
    try {
      await hrmChar.startNotifications();
      setNextAction(`Waiting for ${MEASUREMENT_COUNT} heart rate measurements...`);
      await waitForMeasurements(measurements, MEASUREMENT_COUNT, MEASUREMENT_TIMEOUT_MS);
    } finally {
      hrmChar.oncharacteristicvaluechanged = null;
    }
  }, 60000);

  it('should deliver notifications after stopping and restarting them', async function () {
    const { hrmChar } = await getHRMForTesting();
    const { measurements } = recordMeasurements(hrmChar);

    await hrmChar.startNotifications();
    await waitForMeasurements(measurements, 1, MEASUREMENT_TIMEOUT_MS);

    await hrmChar.stopNotifications();
    // Allow any notification already in flight to arrive before clearing.
    await sleep(2000);
    measurements.length = 0;

    await hrmChar.startNotifications();
    setNextAction(`Waiting for ${MEASUREMENT_COUNT} heart rate measurements after restart...`);
    await waitForMeasurements(measurements, MEASUREMENT_COUNT, MEASUREMENT_TIMEOUT_MS);
  }, 60000);

  it('should deliver notifications when the battery level is read first', async function () {
    const { device, hrmChar } = await getHRMForTesting();
    let batteryService;
    try {
      batteryService = await device.gatt.getPrimaryService('battery_service');
    } catch (e) {
      pending(`Sensor has no battery service: ${e}`);
    }
    const batteryChar = await batteryService.getCharacteristic('battery_level');
    const batteryLevel = (await batteryChar.readValue()).getUint8(0);
    expect(batteryLevel).toBeLessThanOrEqual(100);

    const { measurements } = recordMeasurements(hrmChar);
    await hrmChar.startNotifications();
    setNextAction(`Waiting for ${MEASUREMENT_COUNT} heart rate measurements...`);
    await waitForMeasurements(measurements, MEASUREMENT_COUNT, MEASUREMENT_TIMEOUT_MS);
  }, 60000);
});
