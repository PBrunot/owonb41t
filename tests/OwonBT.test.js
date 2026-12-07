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
        expect(OwonBT.btState.formattedResponse).toBe('Temperature=21 °F');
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

    test('can restart after Stop', async () => {
        expect(await OwonBT.Start()).toBe(true);
        expect(await utils.waitForTimeout(() => OwonBT.btState.parsedResponse != null, 5)).toBe(true);
        expect(await OwonBT.Stop()).toBe(true);
    })
})
