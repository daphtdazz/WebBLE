describe('a notifying characteristic', function () {
  "use strict";

  afterEach(tidyPuckForTesting);

  fit('should be programmable and produce notifications', async function () {
    const { rxChar, txChar, puck, waitFor } = await getPuckForTesting();
    let notifyingCharProgram = `\
// On the Puck.
// uart:true keeps the Nordic UART service the other tests rely on.
NRF.setServices({
  0x1A10: {
    0x1A11: { writable: true, value: [0] },
    0x1A12: { readable: true, notify: true, value: [0] },
  }
}, { uart: true });
let n = 0;
setWatch(function() {
  NRF.updateServices({
    0x1A10 : {
      0x1A12 : {
        value : [n++ & 255],
        notify: true
      }
    }
  });
}, BTN, { repeat:true, edge:"rising", debounce: 50 });
echo("done");
`;
    await safePuckWrite(txChar, notifyingCharProgram);
    puck.gatt.disconnect();

    await progressTest("Power off and on bluetooth on device to pick up new services then Progress test");

    await puck.gatt.connect();
    let customService = await puck.gatt.getPrimaryService(0x1A10);
    let customChar = await customService.getCharacteristic(0x1A12);
    let updates = [];
    customChar.addEventListener("characteristicvaluechanged", (event) => {
      let bytes = new Uint8Array(event.target.value.buffer);
      updates.push(bytes);
      document.getElementById("test-events").innerHTML += `<p>Received bytes: ${bytes}</p>`;
    });
    await customChar.startNotifications();

    setNextAction("Click the puck 3 times to continue");
    while (1) {
      await sleep(100);
      if (updates.length >= 3) {
        break;
      }
    }
    document.getElementById("test-events").innerHTML = ``;
  }, 60000);

});
