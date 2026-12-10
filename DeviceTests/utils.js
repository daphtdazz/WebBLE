function ab2str(buf) {
    "use strict";
    return new TextDecoder().decode(buf);
}

function str2ab(str) {
    "use strict";
    let utf8buf = new TextEncoder().encode(str);
    return utf8buf.buffer;
}

function setNextAction(action) {
  let stepH3 = document.getElementById('next-action');
  stepH3.innerHTML = action;
}
function clearNextAction() {
  setNextAction('');
}

function setProgressTestAction(action) {
  const but = document.getElementById('progress-test');
  if (!but) {
    throw new Error('No #progress-test button');
  }
  but.onclick = action;
}

async function progressTest(msg) {
  return new Promise(function (resolve) {
    setProgressTestAction(() => {
      console.log(`User continuing...`);
      setNextAction('...');
      resolve();
    });
      setNextAction(msg || 'Hit "Progress test"');
  });
}

async function getConnectedDevice(msg, options) {
  await progressTest(msg);

  if (!options) {
    options = {acceptAllDevices: true};
  }

  setNextAction(msg);
  const device = await navigator.bluetooth.requestDevice(options);
  setNextAction('connecting to gatt...');
  await device.gatt.connect();
  setNextAction('...');
  return device;
}

function chunkString(str, length) {
  let result = [];
  for (let ii = 0; ii < str.length; ii += length) {
    result.push(str.slice(ii, ii + length));
  }
  return result;
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
