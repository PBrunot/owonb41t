const OwonBT = require('../owon');
const BT = require('../webbluetooth');
const utils = require('../utils');

OwonBT.SetLogLevel('silent');

describe('Basic API tests, without simulation', () => {
    test('API functions exists', () => {
        expect(typeof OwonBT.Start).toBe('function');
        expect(typeof OwonBT.Stop).toBe('function');
        expect(typeof OwonBT.SetLogLevel).toBe('function');
        expect(typeof OwonBT.SetPacketLog).toBe('function');
        expect(typeof OwonBT.SetSimulation).toBe('function');
        expect(typeof OwonBT.OnMeasurement).toBe('function');
        expect(OwonBT.btState).toBeDefined();
        expect(OwonBT.State).toBeDefined();
    })
    test('btState has the right properties', async () => {
        let data = OwonBT.btState;
        expect(data).toBeDefined();
        expect(data).toHaveProperty('state');
        expect(data).toHaveProperty('prev_state');
        expect(data).toHaveProperty('started');
        expect(data).toHaveProperty('stopRequest');
        expect(data).toHaveProperty('response');
        expect(data).toHaveProperty('responseTimeStamp');
        expect(data).toHaveProperty('parsedResponse');
        expect(data).toHaveProperty('formattedResponse');
        expect(data).toHaveProperty('charRead');
        expect(data).toHaveProperty('btService');
        expect(data).toHaveProperty('btDevice');
        expect(data).toHaveProperty('stats');
        expect(data).toHaveProperty('options');
    })
    test('Stop without Start returns immediately', async () => {
        expect(await OwonBT.Stop()).toBe(true);
        expect(OwonBT.btState.state).toBe(OwonBT.State.NOT_CONNECTED);
    })
})

describe('Protocol parser', () => {
    // word 0 = function << 6 | scale << 3 | decimals ; word 1 = flags ; word 2 = digits, msb is sign
    function parse(hex) {
        BT.parseResponse(utils.hex2buf(hex), new Date());
        return OwonBT.btState.parsedResponse;
    }

    test('DC voltage, positive', () => {
        const r = parse('23 00 00 00 d2 04'); // DCV, unit scale, 3 decimals, 1234
        expect(r.Function).toBe(0);
        expect(r.Measurement).toBeCloseTo(1.234);
        expect(r.Value).toBeCloseTo(1.234);
        expect(r.Overload).toBe(false);
        expect(OwonBT.btState.formattedResponse).toBe('Vdc=1.234 V');
    })
    test('DC voltage, negative (sign bit)', () => {
        const r = parse('23 00 00 00 d2 84');
        expect(r.Measurement).toBeCloseTo(-1.234);
    })
    test('sign bit boundaries', () => {
        expect(parse('20 00 00 00 ff 7f').Measurement).toBe(32767);
        expect(parse('20 00 00 00 00 80').Measurement).toBe(-0);
        expect(parse('20 00 00 00 01 80').Measurement).toBe(-1);
    })
    test('scale is applied to Value', () => {
        const mv = parse('19 00 00 00 d2 04'); // DCV, milli, 1 decimal
        expect(mv.Measurement).toBeCloseTo(123.4);
        expect(mv.Value).toBeCloseTo(0.1234);
        expect(OwonBT.btState.formattedResponse).toBe('Vdc=123.4 mV');

        const kohm = parse('2a 01 00 00 d2 04'); // Ohm, kilo, 2 decimals
        expect(kohm.Function).toBe(4);
        expect(kohm.Value).toBeCloseTo(12340);
        expect(OwonBT.btState.formattedResponse).toBe('R=12.34 kOhms');
    })
    test('overload', () => {
        const r = parse('27 01 00 00 00 00'); // Ohm, 7 decimals = overload
        expect(r.Overload).toBe(true);
        expect(OwonBT.btState.formattedResponse).toContain('OVERLOAD');
    })
    test('flags word', () => {
        const none = parse('23 00 00 00 d2 04');
        expect(none).toMatchObject({ Hold: false, Relative: false, AutoRange: false, LowBattery: false, Min: false, Max: false });
        const some = parse('23 00 2d 00 d2 04'); // hold + auto + low battery + max
        expect(some).toMatchObject({ Hold: true, Relative: false, AutoRange: true, LowBattery: true, Min: false, Max: true });
    })
    test('temperature units', () => {
        parse('61 02 00 00 d2 00'); // TempF, unit scale, 1 decimal
        expect(OwonBT.btState.formattedResponse).toBe('Temperature=21.0 °F');
    })
})

describe('Packets captured from a real B41T+', () => {
    const capture = require('./fixtures/b41t-dcv-capture.json');

    function parse(hex) {
        BT.parseResponse(utils.hex2buf(hex), new Date());
        return { parsed: OwonBT.btState.parsedResponse, text: OwonBT.btState.formattedResponse };
    }

    test('V DC position, autorange (the meter sets the upper bits of the first word)', () => {
        const r = parse('24 f0 04 00 6d 00');
        expect(r.parsed).toMatchObject({ Function: 0, Decimal: 4, Scale: 4, Overload: false, AutoRange: true, Hold: false, LowBattery: false });
        expect(r.parsed.Measurement).toBeCloseTo(0.0109);
        expect(r.parsed.Value).toBeCloseTo(0.0109);
        expect(r.text).toBe('Vdc=0.0109 V');

        const negative = parse('24 f0 04 00 3d 80');
        expect(negative.parsed.Measurement).toBeCloseTo(-0.0061);
        expect(negative.text).toBe('Vdc=-0.0061 V');
    })
    test('mV DC position, manual range', () => {
        const r = parse('1a f0 00 00 e7 1b');
        expect(r.parsed).toMatchObject({ Function: 0, Decimal: 2, Scale: 3, Overload: false, AutoRange: false });
        expect(r.parsed.Measurement).toBeCloseTo(71.43);
        expect(r.parsed.Value).toBeCloseTo(0.07143);
        expect(r.text).toBe('Vdc=71.43 mV');

        const negative = parse('1a f0 00 00 34 8c');
        expect(negative.parsed.Measurement).toBeCloseTo(-31.24);
        expect(negative.parsed.Value).toBeCloseTo(-0.03124);
    })
    test('trailing zeros are kept, as on the meter display', () => {
        expect(parse('1a f0 00 00 0a 00').text).toBe('Vdc=0.10 mV');
        expect(parse('1a f0 00 00 00 00').text).toBe('Vdc=0.00 mV');
        // The meter also sends a negative zero
        expect(parse('1a f0 00 00 00 80').text).toBe('Vdc=0.00 mV');
    })
    test('the whole capture parses as DC voltage within range', () => {
        expect(capture.packets.length).toBeGreaterThan(100);
        for (const hex of capture.packets) {
            const { parsed, text } = parse(hex);
            expect(parsed.Function).toBe(0);
            expect(parsed.Overload).toBe(false);
            expect(Number.isFinite(parsed.Value)).toBe(true);
            expect(Math.abs(parsed.Value)).toBeLessThan(1);
            expect(parsed.Value).toBeCloseTo(parsed.Measurement * (parsed.Scale == 3 ? 0.001 : 1));
            expect(text).toMatch(/^Vdc=-?\d+\.\d+ m?V$/);
        }
    })
})

describe('Simulation', () => {
    beforeAll(() => {
        OwonBT.SetSimulation(true);
    })
    afterAll(async () => {
        await OwonBT.Stop();
        OwonBT.SetSimulation(false);
    })

    test('Start, receive measurements, Stop', async () => {
        const received = [];
        const unsubscribe = OwonBT.OnMeasurement(m => received.push(m));

        expect(await OwonBT.Start()).toBe(true);
        expect(OwonBT.btState.state).toBe(OwonBT.State.IDLE);

        expect(await utils.waitForTimeout(() => received.length >= 3, 5)).toBe(true);
        expect(received[0].Function).toBe(0);
        expect(Math.abs(received[0].Value)).toBeLessThanOrEqual(5);
        expect(received[0].AutoRange).toBe(true);
        expect(OwonBT.btState.stats.responses).toBeGreaterThanOrEqual(3);

        unsubscribe();
        const count = received.length;
        await utils.sleep(300);
        expect(received.length).toBe(count);

        expect(await OwonBT.Stop()).toBe(true);
        expect(OwonBT.btState.state).toBe(OwonBT.State.STOPPED);
        expect(OwonBT.btState.parsedResponse).toBeNull();
        expect(OwonBT.btState.formattedResponse).toBe('');
    })

    test('connection steps run back to back, without waiting between states', async () => {
        const begin = Date.now();
        expect(await OwonBT.Start()).toBe(true);
        const elapsed = Date.now() - begin;
        // Simulated pairing (50 ms) and subscribing (10 ms), plus the polling of Start() (up to 125 ms)
        expect(elapsed).toBeLessThan(350);
        expect(await OwonBT.Stop()).toBe(true);
    })

    test('reconnects after a disconnect event, as seen on a real meter', async () => {
        expect(await OwonBT.Start()).toBe(true);
        expect(await utils.waitForTimeout(() => OwonBT.btState.parsedResponse != null, 5)).toBe(true);
        const disconnects = OwonBT.btState.stats["GATT disconnects"];
        const subscribes = OwonBT.btState.stats["subcribes"];

        await BT.onDisconnected();
        // The stale measurement is dropped and the state machine resubscribes without pairing again
        expect(OwonBT.btState.state).toBe(OwonBT.State.DEVICE_PAIRED);
        expect(OwonBT.btState.parsedResponse).toBeNull();
        expect(OwonBT.btState.formattedResponse).toBe('');
        expect(OwonBT.btState.stats["GATT disconnects"]).toBe(disconnects + 1);

        expect(await utils.waitForTimeout(() => OwonBT.btState.state == OwonBT.State.IDLE && OwonBT.btState.parsedResponse != null, 5)).toBe(true);
        expect(OwonBT.btState.stats["subcribes"]).toBe(subscribes + 1);
        expect(await OwonBT.Stop()).toBe(true);
    })

    test('a disconnect event after Stop does not restart anything', async () => {
        expect(await OwonBT.Start()).toBe(true);
        expect(await OwonBT.Stop()).toBe(true);

        await BT.onDisconnected();
        expect(OwonBT.btState.state).toBe(OwonBT.State.STOPPED);
        expect(OwonBT.btState.started).toBe(false);
        expect(await OwonBT.Stop()).toBe(true);
    })

    test('measurement is dropped when the meter goes silent', async () => {
        const previous = OwonBT.btState.options.dataTimeoutMs;
        OwonBT.btState.options.dataTimeoutMs = 300;
        try {
            expect(await OwonBT.Start()).toBe(true);
            expect(await utils.waitForTimeout(() => OwonBT.btState.parsedResponse != null, 5)).toBe(true);
            const stalls = OwonBT.btState.stats["stalls"];

            // Link stalls: still connected, but no more notifications
            BT.stopFakeNotifications();
            expect(await utils.waitForTimeout(() => OwonBT.btState.parsedResponse == null, 5)).toBe(true);
            expect(OwonBT.btState.state).toBe(OwonBT.State.IDLE);
            expect(OwonBT.btState.formattedResponse).toBe('');
            expect(OwonBT.btState.stats["stalls"]).toBe(stalls + 1);

            // Data resumes
            BT.startFakeNotifications();
            expect(await utils.waitForTimeout(() => OwonBT.btState.parsedResponse != null, 5)).toBe(true);
            expect(OwonBT.btState.stats["stalls"]).toBe(stalls + 1);
        } finally {
            OwonBT.btState.options.dataTimeoutMs = previous;
            await OwonBT.Stop();
        }
    })

    test('can restart after Stop', async () => {
        expect(await OwonBT.Start()).toBe(true);
        expect(await utils.waitForTimeout(() => OwonBT.btState.parsedResponse != null, 5)).toBe(true);
        expect(await OwonBT.Stop()).toBe(true);
    })
})
