# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

JavaScript library (npm package `owonb41t`) that reads live measurements from an OWON B41T+ digital multimeter over Web Bluetooth, plus a demo page (`multimeter.html`, served from GitHub Pages at https://pbrunot.github.io/owonb41t/multimeter.html).

## Commands

- `npm ci` - install dependencies
- `npm test` - run Jest tests
- `npx jest -t "btState has the right properties"` - run a single test by name
- `npm run dev` - Browserify bundle to `dist/bt-owon-bt.js` (unminified, global `OwonBT`)
- `npm run dist` - minified bundle + source map to `dist/bt-owon-bt.min.js`

There is no linter configured.

## Release / build artifacts

- `dist/` is **committed** and is what consumers use. `multimeter.html` loads `./dist/bt-owon-bt.js` (the *dev* build), so after changing `owon.js`, `webbluetooth.js` or `utils.js`, run `npm run dev` (and `npm run dist`) and commit the regenerated bundles, otherwise the GitHub Pages demo keeps running old code.
- `dist/lcd.js` is a prebuilt copy of the `dot-matrix-lcd` dev dependency (global `LCD`) used only by the demo page; it is not produced by any npm script and is not published (see `files` in `package.json`).
- `.github/workflows/publish.yml` runs on **every push to `main`**: `npm ci`, both builds, tests, then `npm publish` via npm trusted publishing (OIDC — needs Node 24 / npm 11, no `NPM_TOKEN`). The publish step is skipped when `version` in `package.json` is already on npm, so bump it whenever a push to `main` should release.

- `.github/workflows/pages.yml` deploys the demo to GitHub Pages on every push to `main` (Pages source is set to "GitHub Actions", not the legacy branch build). It publishes only `multimeter.html`, `dmm.png`, `dist/` and a generated `index.html` redirect — add any new file the demo needs to its "Assemble site" step.

## Architecture

Three CommonJS source files, bundled with Browserify `--standalone OwonBT`:

- `owon.js` - public API: `Start()`, `Stop()`, `SetLogLevel()`, `SetPacketLog()`, `SetSimulation()`, `OnMeasurement()`, plus the `btState` object and `State` enum re-exported from `webbluetooth.js`.
- `webbluetooth.js` - the state machine, Web Bluetooth calls and the protocol parser.
- `utils.js` - `sleep` / `waitFor` / `waitForTimeout` polling helpers and `buf2hex` / `hex2buf`.

### State machine (polling, not event-driven)

`stateMachine()` re-schedules itself every 450 ms (20 ms in simulation) until the state is `STOPPED`, or immediately when the action it just ran changed the state, so the connection steps run back to back. Each tick picks one action from `btState.state` and logs its duration at debug level:

`NOT_CONNECTED` → `btPairDevice` → `DEVICE_PAIRED` → `btSubscribe` → `METER_INIT` → `IDLE`

- All coordination goes through the single module-level `btState` object: `Start()` kicks the loop and then polls with `utils.waitFor` until `IDLE` or `STOPPED`; `Stop()` sets `btState.stopRequest` and polls until the loop clears `btState.started`. Consumers either poll `btState.parsedResponse` / `formattedResponse` / `stats` on a timer (the demo page does) or register a callback with `OnMeasurement()`, which returns an unsubscribe function.
- `State` values are human-readable strings shown directly in the UI — compare against the `State` constants, never literals.
- `Start()` must be triggered by a user gesture (Web Bluetooth `requestDevice` requirement).
- Reconnect: the `gattserverdisconnected` handler sets state back to `DEVICE_PAIRED` (only while the loop is running), so the loop re-subscribes without re-pairing. `disconnect()` removes that listener first to avoid auto-reconnect on a deliberate stop. Disconnecting clears `parsedResponse` / `formattedResponse` so stale values are not shown as live. `SUBSCRIBING` times out after 30 s (1 s in simulation) by consecutive-tick count (`state_cpt`).
- No-data watchdog: on a real meter a stalled link goes silent for about 10 s before the browser fires `gattserverdisconnected`. In `IDLE`, when no notification arrived for `btState.options.dataTimeoutMs` (3000, 0 disables), the measurement is cleared and `stats.stalls` is incremented; the connection itself is left alone.
- `ERROR` leads to `disconnect` → `STOPPED`; calling `Start()` again restarts.
- The OWON meter is notification-only; nothing is written to it. The `METER_INIT`, `METER_INITIALIZING` and `BUSY` states are leftovers from the Modbus meter project this was adapted from, kept because `State` is public API.
- `btState.options.deviceFilters` (default `null` = list all devices) is passed as `filters` to `requestDevice`.
- Simulation mode (`SetSimulation(true)`) swaps in `fakePairDevice` / `fakeSubscribe`, shortens delays, and emits a fake DC-voltage sine notification every 100 ms through the real `handleNotifications` path.

### Protocol (OWON B35, used by B41T+)

Reference: https://github.com/DeanCording/owonb35. Service `0000fff0-…`, notify characteristic `0000fff4-…`. Each notification is 6 bytes (3 little-endian uint16), parsed in `parseResponse()`:

- word 0: bits 0-2 decimal places (7 = overload), bits 3-5 scale (1=n, 2=µ, 3=m, 4=unit, 5=k, 6=M), bits 6-9 function (DCV, ACV, DCA, ACA, Ohm, Cap, Hz, Duty, TempC, TempF, Diode, Continuity, hFE)
- word 1: flags — 0x01 hold, 0x02 relative, 0x04 autorange, 0x08 low battery, 0x10 min, 0x20 max
- word 2: display digits, MSB is the sign bit

Output goes to `btState.parsedResponse` (`Measurement` is the displayed number, `Value` is normalized to base units, flags as booleans) and `btState.formattedResponse` (display string). A notification shorter than 6 bytes is dropped.

`SetPacketLog(true)` appends raw + parsed notifications to `localStorage["OwonBTTrace"]` for debugging (last 2000 kept; logging turns itself off if storage fails).

## Testing

`tests/OwonBT.test.js` covers the API surface, the parser (`parseResponse` / `formatParsedResponse` are exported from `webbluetooth.js` for this, fed with `utils.hex2buf` packets, including `tests/fixtures/b41t-dcv-capture.json`, 157 notifications captured from a real B41T+) and, in simulation mode, a full Start → measurements → Stop cycle, reconnection after a disconnect event and the no-data watchdog (`onDisconnected` and the fake-notification start/stop are exported from `webbluetooth.js` for this). Jest runs in its default Node environment (`jest-environment-jsdom` is installed but not configured), so `navigator.bluetooth`, `window` and `localStorage` are unavailable; the real Bluetooth path can only be checked in a browser with the meter.
