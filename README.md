# Owon B41t web interface

Javascript interface for digital multimeter OWON B41T+

Test it here in your browser: [Github webpage](https://pbrunot.github.io/owonb41t/multimeter.html) 

![image](https://github.com/PBrunot/owonb41t/assets/6236243/b0cb0a81-5eff-47bf-b08c-5f332fa6a527)

# Usage

Install from npm:

```
npm install owonb41t
```

Then include `dist/bt-owon-bt.min.js` with a script tag (global `OwonBT`), or `require('owonb41t')` with a bundler.

```js
// Must be called from a user gesture (e.g. a button click).
// The browser shows its pairing dialog: the meter appears as "BDM" or "LILLIPUT".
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

The parsed measurement has these fields:

| Field | Content |
| --- | --- |
| `Function`, `Function description` | Function code (0 = DC voltage, 1 = AC voltage, 2 = DC current, 3 = AC current, 4 = resistance, 5 = capacitance, 6 = frequency, 7 = duty cycle, 8 = °C, 9 = °F, 10 = diode, 11 = continuity, 12 = hFE) and its text |
| `Measurement`, `Decimal`, `Scale` | Number as shown on the meter, its number of decimals, and the range prefix (1 = n, 2 = µ, 3 = m, 4 = none, 5 = k, 6 = M) |
| `Value` | The measurement converted to the base unit (V, A, Ohm, F, Hz...) |
| `Overload` | `true` when the meter displays an overload |
| `Hold`, `Relative`, `AutoRange`, `Min`, `Max`, `LowBattery` | Meter indicators |
| `Timestamp` | Date of the notification |

Other state is available in `OwonBT.btState`: `state` (one of the `OwonBT.State` texts) and `stats` (counters such as responses, disconnections and stalls).

If the connection drops, the library reconnects to the same meter on its own, without a new pairing dialog, until `Stop()` is called.

Options and helpers:

- `OwonBT.btState.options.deviceFilters` - optional [Web Bluetooth scan filters](https://developer.mozilla.org/en-US/docs/Web/API/Bluetooth/requestDevice#filters) to shorten the pairing dialog. By default all nearby devices are listed.
- `OwonBT.btState.options.dataTimeoutMs` - when the meter stays silent for this long (default 3000 ms, 0 to disable), the last measurement is dropped instead of being shown as live. `parsedResponse` is also `null` while reconnecting after a disconnection.
- `OwonBT.SetSimulation(true)` - no bluetooth: `Start()` emits a simulated DC voltage, useful for UI development and tests.
- `OwonBT.SetLogLevel(0-5)` - logging verbosity (0=TRACE, 5=SILENT).
- `OwonBT.SetPacketLog(true)` - trace the last 2000 packets into `localStorage["OwonBTTrace"]`.

# Development

```
npm ci          # install dependencies
npm test        # run the tests (parser, simulated connection, packets captured from a real meter)
npm run dev     # build dist/bt-owon-bt.js, used by multimeter.html
npm run dist    # build dist/bt-owon-bt.min.js
```

The bundles in `dist/` are committed: rebuild them after changing the sources.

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

