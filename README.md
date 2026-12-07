# Owon B41t web interface

Javascript interface for digital multimeter OWON B41T+

Test it here in your browser: [Github webpage](https://pbrunot.github.io/owonb41t/multimeter.html) 

![image](https://github.com/PBrunot/owonb41t/assets/6236243/b0cb0a81-5eff-47bf-b08c-5f332fa6a527)

# Usage

Include `dist/bt-owon-bt.min.js` with a script tag (global `OwonBT`), or `require('owonb41t')` with a bundler.

```js
// Must be called from a user gesture (e.g. a button click)
await OwonBT.Start();

// Called after each notification from the meter
const unsubscribe = OwonBT.OnMeasurement(m => {
    console.log(m["Function description"], m.Value, m.Hold, m.LowBattery);
});

// Or poll the latest values
OwonBT.btState.formattedResponse;   // e.g. "Vdc=1.234 V"
OwonBT.btState.parsedResponse;      // parsed object, null when not connected

await OwonBT.Stop();
```

- `OwonBT.btState.options.deviceFilters` - optional [Web Bluetooth scan filters](https://developer.mozilla.org/en-US/docs/Web/API/Bluetooth/requestDevice#filters) to shorten the pairing dialog. By default all nearby devices are listed.
- `OwonBT.btState.options.dataTimeoutMs` - when the meter stays silent for this long (default 3000 ms, 0 to disable), the last measurement is dropped instead of being shown as live. `parsedResponse` is also `null` while reconnecting after a disconnection.
- `OwonBT.SetSimulation(true)` - no bluetooth: `Start()` emits a simulated DC voltage, useful for UI development and tests.
- `OwonBT.SetLogLevel(0-5)` - logging verbosity (0=TRACE, 5=SILENT).
- `OwonBT.SetPacketLog(true)` - trace the last 2000 packets into `localStorage["OwonBTTrace"]`.

# Requirements

- It requires a modern browser with Javascript Bluetooth enabled (tested with Chrome and Edge)
- Bluetooth BLE 4.0+ hardware interface
- Check bluetooth first with Chrome browser: chrome://bluetooth-internals

I tested with TP-Link UB400 adapted module on Desktop Windows 10.

# Owon meters protocol

B41T+ follows B35 protocol, which is described here : https://github.com/DeanCording/owonb35

Basically every BT notification contains 3 int16:
- one identifying the active measure, the number of decimals, and the units
- one identifying the measure type (hold/relative/auto/low battery/min/max)
- one containing the displays digits with most significant bit used as sign bit 

# Bluetooth with Javascript

Reference document : [Web Bluetooth](https://googlechrome.github.io/samples/web-bluetooth/index.html)

