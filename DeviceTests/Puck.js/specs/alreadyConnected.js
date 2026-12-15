/*global
    describe, it, expect, NORDIC_SERVICE, NORDIC_RX, NORDIC_TX, getPuckForTesting,
    getConnectedDevice, progressTest, safePuckWrite, tidyPuckForTesting, ab2str
*/

// Issue #49: devices already connected to the system stop advertising, so are not found by
// scanning and must be retrieved from CoreBluetooth instead. A puck we are connected to is
// connected to the system, so is a convenient way to test this.
describe('An already connected device', function () {
  "use strict";

  afterEach(tidyPuckForTesting);

  async function expectToOfferConnectedPuck(options, filterDescription) {
    const { txChar, puck, waitFor } = await getPuckForTesting();
    expect(puck.gatt.connected).toBeTruthy();

    const dev = await getConnectedDevice(
      `Pick the same (already connected) puck again using ${filterDescription}`,
      options
    );
    expect(dev.id).toEqual(puck.id);
    expect(dev.gatt.connected).toBeTruthy();

    // The original connection should still work after being picked again.
    const prompt = waitFor('\n>$');
    await safePuckWrite(txChar, '\n');
    await prompt;
  }

  it('should be offered when filtering by service', async function () {
    await expectToOfferConnectedPuck(
      {filters: [{services: [NORDIC_SERVICE]}]},
      'a service filter'
    );
  }, 60000);

  it('should be offered when filtering by name with optional services', async function () {
    await expectToOfferConnectedPuck(
      {filters: [{namePrefix: 'Puck.js'}], optionalServices: [NORDIC_SERVICE]},
      'a name filter'
    );
  }, 60000);

  // iOS only lists connected devices matching a service we name, so the page has to say which.
  it('should be offered when accepting all devices with optional services', async function () {
    await expectToOfferConnectedPuck(
      {acceptAllDevices: true, optionalServices: [NORDIC_SERVICE]},
      'acceptAllDevices'
    );
  }, 60000);
});

// Issue #49 proper: the device is connected to the system by a different app, so WebBLE has
// never seen it and it isn't advertising.
describe('A device connected by another app', function () {
  "use strict";

  it('should be offered and usable', async function () {
    await progressTest(
      'Open the nRF Connect app, connect to a Puck.js there (so that it discovers its ' +
      'services), leave it connected, come back and hit "Progress test"'
    );

    const puck = await getConnectedDevice(
      'Pick the puck that is connected in nRF Connect',
      {filters: [{namePrefix: 'Puck.js', services: [NORDIC_SERVICE]}]}
    );
    try {
      expect(puck.gatt.connected).toBeTruthy();

      // Prove the connection works by getting a prompt back from the puck's REPL.
      const service = await puck.gatt.getPrimaryService(NORDIC_SERVICE);
      const [rxChar, txChar] = await Promise.all([
        service.getCharacteristic(NORDIC_RX),
        service.getCharacteristic(NORDIC_TX),
      ]);
      let output = '';
      const prompt = new Promise((resolve) => {
        rxChar.addEventListener('characteristicvaluechanged', (event) => {
          output += ab2str(event.target.value.buffer);
          if (output.search('\n>$') !== -1) {
            resolve();
          }
        });
      });
      await rxChar.startNotifications();
      await safePuckWrite(txChar, '\n');
      await prompt;
      expect(output).toMatch('\n>$');
    } finally {
      puck.gatt.disconnect();
    }

    // WebBLE disconnecting doesn't drop nRF Connect's connection, which would stop the puck
    // advertising for later tests.
    await progressTest(
      'Disconnect the puck in nRF Connect, come back and hit "Progress test"'
    );
  }, 180000);
});
