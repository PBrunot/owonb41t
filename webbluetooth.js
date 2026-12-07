'use strict';

/**
 *  Bluetooth handling module, including main state machine loop.
 *  This module interacts with browser for bluetooth comunications and pairing, and parses the OWON notifications.
 */

const log = require('loglevel');
const utils = require('./utils');

var simulation = false;
var logging = false;

/*
 * Bluetooth constants
 */
const BlueToothOWON = {
    ServiceUuid: '0000fff0-0000-1000-8000-00805f9b34fb', // bluetooth service for Owon B41T+
    NotificationsUuid: '0000fff4-0000-1000-8000-00805f9b34fb',
};

/*
 * Internal state machine descriptions
 */
const State = {
    NOT_CONNECTED: 'Not connected',
    CONNECTING: 'Bluetooth device pairing...',
    DEVICE_PAIRED: 'Device paired',
    SUBSCRIBING: 'Bluetooth interfaces connecting...',
    IDLE: 'Idle',
    BUSY: 'Busy',
    ERROR: 'Error',
    STOPPING: 'Closing BT interfaces...',
    STOPPED: 'Stopped',
    METER_INIT: 'Meter connected',
    METER_INITIALIZING: 'Reading meter state...'
};

class APIState {
    constructor() {
        this.state = State.NOT_CONNECTED;
        this.prev_state = State.NOT_CONNECTED;
        this.state_cpt = 0;

        this.started = false; // State machine status
        this.stopRequest = false; // To request disconnect


        // last notification
        this.response = null;
        this.responseTimeStamp = new Date();
        this.parsedResponse = null;
        this.formattedResponse = '';

        // bluetooth properties
        this.charRead = null;
        this.btService = null;
        this.btDevice = null;

        // general statistics for debugging
        this.stats = {
            "responses": 0,
            "GATT disconnects": 0,
            "exceptions": 0,
            "subcribes": 0,
            "responseTime": 0.0,
            "lastResponseTime": 0.0,
            "stalls": 0,
            "last_connect": new Date(2020, 1, 1).toISOString()
        };

        this.options = {
            // Optional array of Web Bluetooth scan filters, e.g. [{ namePrefix: "BDM" }].
            // When null, all nearby devices are listed in the browser pairing dialog.
            "deviceFilters": null,
            // The meter sends about two notifications per second. When none arrives for this
            // long while connected, the last measurement is dropped instead of being shown as live.
            "dataTimeoutMs": 3000
        }
    }
}

let btState = new APIState();

/**
 * Main loop of the meter handler.
 * */
async function stateMachine() {
    var nextAction;
    var DELAY_MS = (simulation ? 20 : 450); // Update the status every X ms.
    var TIMEOUT_MS = (simulation ? 1000 : 30000); // Give up some operations after X ms.
    btState.started = true;

    // Consecutive state counted. Can be used to timeout.
    if (btState.state == btState.prev_state) {
        btState.state_cpt++;
    } else {
        btState.state_cpt = 0;
    }

    // Stop request from API
    if (btState.stopRequest) {
        btState.state = State.STOPPING;
    }

    // Only trace the state when it changes, to keep the debug log readable
    if (btState.state != btState.prev_state) {
        log.debug("State: " + btState.prev_state + " -> " + btState.state);
    }
    switch (btState.state) {
        case State.NOT_CONNECTED: // initial state on Start()
            if (simulation) {
                nextAction = fakePairDevice;
            } else {
                nextAction = btPairDevice;
            }
            break;
        case State.CONNECTING: // waiting for connection to complete
            nextAction = undefined;
            break;
        case State.DEVICE_PAIRED: // connection complete, acquire meter state
            if (simulation) {
                nextAction = fakeSubscribe;
            } else {
                nextAction = btSubscribe;
            }
            break;
        case State.SUBSCRIBING: // waiting for Bluetooth interfaces
            nextAction = undefined;
            if (btState.state_cpt > (TIMEOUT_MS / DELAY_MS)) {
                // Timeout, try to resubscribe
                log.warn("Timeout in SUBSCRIBING");
                btState.state = State.DEVICE_PAIRED;
                btState.state_cpt = 0;
            }
            break;
        case State.METER_INIT: // ready to communicate, acquire meter status
            nextAction = meterInit;
            break;
        case State.METER_INITIALIZING: // reading the meter status
            nextAction = undefined;
            if (btState.state_cpt > (TIMEOUT_MS / DELAY_MS)) {
                log.warn("Timeout in METER_INITIALIZING");
                // Timeout, try to resubscribe
                if (simulation) {
                    nextAction = fakeSubscribe;
                } else {
                    nextAction = btSubscribe;
                }
                btState.state_cpt = 0;
            }
            break;
        case State.IDLE: // receiving notifications
            nextAction = undefined;
            checkDataStall();
            break;
        case State.ERROR: // anytime an error happens
            nextAction = disconnect;
            break;
        case State.BUSY: // while a command in going on
            nextAction = undefined;
            if (btState.state_cpt > (TIMEOUT_MS / DELAY_MS)) {
                log.warn("Timeout in BUSY");
                // Timeout, try to resubscribe
                if (simulation) {
                    nextAction = fakeSubscribe;
                } else {
                    nextAction = btSubscribe;
                }
                btState.state_cpt = 0;
            }
            break;
        case State.STOPPING:
            nextAction = disconnect;
            break;
        case State.STOPPED: // after a disconnector or Stop() request, stops the state machine.
            nextAction = undefined;
            break;
        default:
            break;
    }

    btState.prev_state = btState.state;
    var stateBefore = btState.state;

    if (nextAction != undefined) {
        var actionStart = Date.now();
        log.debug("\tExecuting:" + nextAction.name);
        try {
            await nextAction();
            log.debug("\t" + nextAction.name + " took " + (Date.now() - actionStart) + " ms");
        }
        catch (e) {
            log.error("Exception in state machine", e);
        }
    }
    if (btState.state != State.STOPPED) {
        // When the action moved to another state, run the next step right away:
        // waiting a full period between each connection step only adds delay.
        var delay = (btState.state != stateBefore) ? 0 : DELAY_MS;
        utils.sleep(delay).then(() => stateMachine());
    }
    else {
        log.debug("\tTerminating State machine");
        btState.started = false;
    }
}

/**
 * Nothing to read from the meter at start: it only sends notifications.
 * */
async function meterInit() {
    btState.state = State.IDLE;
}

/*
 * Close the bluetooth interface (unpair)
 * */
async function disconnect() {
    stopFakeNotifications();
    try {
        if (btState.btDevice != null) {
            if (btState.btDevice?.gatt?.connected) {
                log.warn("* Calling disconnect on btdevice");
                // Avoid the event firing which may lead to auto-reconnect
                btState.btDevice.removeEventListener('gattserverdisconnected', onDisconnected);
                btState.btDevice.gatt.disconnect();
            }
        }
        btState.btService = null;
    }
    catch { }
    releaseCharacteristic();
    clearMeasurement();
    btState.state = State.STOPPED;
}

/**
 * Detach the notification handler from the current characteristic, if any.
 * */
function releaseCharacteristic() {
    if (btState.charRead != null) {
        try {
            btState.charRead.removeEventListener('characteristicvaluechanged', handleNotifications);
        } catch { }
    }
    btState.charRead = null;
}

/**
 * Forget the last measurement, so that stale values are not presented as live.
 * */
var lastNotificationMs = 0;

/**
 * A stalled link stops delivering notifications several seconds before the browser
 * reports the disconnection. Forget the last measurement meanwhile.
 * */
function checkDataStall() {
    var timeout = btState.options?.dataTimeoutMs;
    if (!(timeout > 0) || btState.parsedResponse == null) {
        return;
    }
    if (Date.now() - lastNotificationMs > timeout) {
        log.warn("No data from the meter for " + timeout + " ms, measurement dropped");
        btState.stats["stalls"]++;
        clearMeasurement();
    }
}

function clearMeasurement() {
    btState.response = null;
    btState.parsedResponse = null;
    btState.formattedResponse = '';
    lastTimeStamp = 0;
}

/**
 * Event called by browser BT api when the device disconnect
 * */
async function onDisconnected() {
    btState.btService = null;
    btState.stats["GATT disconnects"]++;
    clearMeasurement();
    if (!btState.started || btState.state == State.STOPPING || btState.state == State.STOPPED) {
        // The state machine is not running (or is closing): nothing to reconnect
        log.warn("* GATT Server disconnected event *");
        return;
    }
    log.warn("* GATT Server disconnected event, will try to reconnect *");
    btState.state = State.DEVICE_PAIRED; // Try to auto-reconnect the interfaces without pairing
}

const PACKET_SIZE = 6; // 3 x uint16
const PACKET_LOG_KEY = "OwonBTTrace";
const PACKET_LOG_MAX = 2000; // Oldest packets are dropped beyond this count

/**
 * Appends a packet to the local storage trace. Never throws.
 * @param {ArrayBuffer} buffer raw notification
 */
function logPacket(buffer) {
    try {
        var packet = { 'notification': utils.buf2hex(buffer), 'parsed': btState.parsedResponse };
        var packets = window.localStorage.getItem(PACKET_LOG_KEY);
        packets = (packets == null) ? [] : JSON.parse(packets);
        packets.push(packet);
        if (packets.length > PACKET_LOG_MAX) {
            packets = packets.slice(packets.length - PACKET_LOG_MAX);
        }
        window.localStorage.setItem(PACKET_LOG_KEY, JSON.stringify(packets));
    }
    catch (err) {
        log.warn("Packet logging failed, disabling it: " + err.message);
        logging = false;
    }
}

/**
 * Wall-clock date of an event. Event.timeStamp is relative to the page time origin
 * in current browsers, and an epoch value in older ones.
 * @param {Event} event
 * @returns {Date}
 */
function eventDate(event) {
    var ts = event.timeStamp;
    if (typeof ts !== 'number' || isNaN(ts)) {
        return new Date();
    }
    if (ts < 1e11 && typeof performance !== 'undefined' && typeof performance.timeOrigin === 'number') {
        return new Date(performance.timeOrigin + ts);
    }
    return new Date(ts);
}

var measurementListeners = [];

/**
 * Registers a function called with btState.parsedResponse after each notification.
 * @param {function} callback
 * @returns {function} call it to unregister
 */
function OnMeasurement(callback) {
    if (typeof callback !== 'function') {
        throw new TypeError('Expected callback to be a function');
    }
    measurementListeners.push(callback);
    return function () {
        var idx = measurementListeners.indexOf(callback);
        if (idx >= 0) {
            measurementListeners.splice(idx, 1);
        }
    };
}

function notifyMeasurement() {
    for (var listener of measurementListeners.slice()) {
        try {
            listener(btState.parsedResponse);
        } catch (err) {
            log.error("Exception in measurement callback", err);
        }
    }
}

var lastTimeStamp = 0;
/**
 * Event called by bluetooth characteristics when receiving data
 * @param {any} event
 */
function handleNotifications(event) {
    var delay = 0;
    let value = event.target.value;
    if (value == null) {
        return;
    }
    // Each notification is one complete packet
    let buffer = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    log.debug('<< ' + utils.buf2hex(buffer));
    if (buffer.byteLength < PACKET_SIZE) {
        log.warn("Notification too short, ignored: " + utils.buf2hex(buffer));
        return;
    }

    // Keep the event original timestamp !!
    btState.responseTimeStamp = eventDate(event);
    if (lastTimeStamp > 0) {
        delay = event.timeStamp - lastTimeStamp; // ms between notifications
    }
    lastTimeStamp = event.timeStamp;
    lastNotificationMs = Date.now();

    parseResponse(buffer, btState.responseTimeStamp);

    if (logging) {
        logPacket(buffer);
    }

    if (delay > 0) {
        btState.stats["lastResponseTime"] = delay;
        btState.stats["responseTime"] = (btState.stats["responseTime"] * (btState.stats["responses"] - 1.0) + delay) / btState.stats["responses"];
    }
    btState.stats["responses"]++;

    notifyMeasurement();
}

/* OWON */

const DCV = 0x0;
const ACV = 0x1;
const DCA = 0x2;
const ACA = 0x3;
const Ohm = 0x4;
const Cap = 0x5;
const Hz = 0x6;
const Duty = 0x7;
const TempC = 0x8;
const TempF = 0x9;
const Diode = 0xA;
const Continuity = 0xB;
const hFE = 0xC;

/**
 * Text for a measurement, e.g. "Vdc=0.0109 V"
 * @param {number} fun function code
 * @param {number} measurement displayed number
 * @param {number} scale scale code
 * @param {boolean} overload
 * @param {number} [decimal] decimals shown on the meter; keeps the trailing zeros when given
 */
function formatParsedResponse(fun, measurement, scale, overload, decimal) {
    var measure = "?";
    var units = "";

    switch (fun) {
        case DCV:
            measure = "Vdc=";
            units = "V";
            break;
        case ACV:
            measure = "Vac=";
            units = "V";
            break;
        case DCA:
            measure = "Idc=";
            units = "A";
            break;
        case ACA:
            measure = "Iac=";
            units = "A";
            break;
        case Ohm:
            measure = "R=";
            units = "Ohms";
            break;
        case Cap:
            measure = "C=";
            units = "F";
            break;
        case Hz:
            measure = "Frequency=";
            units = "Hz";
            break;
        case Duty:
            measure = "Duty=";
            units = "%";
            break;
        case TempC:
            measure = "Temperature=";
            units = "°C";
            break;
        case TempF:
            measure = "Temperature=";
            units = "°F";
            break;
        case Diode:
            measure = "Diode=";
            units = "V";
            break;
        case Continuity:
            measure = "Continuity=";
            units = "Ohms";
            break;
        case hFE:
            measure = "hFE=";
            units = "";
            break;
        default:
            measure = "?=";
            units = "?";
            break;
    }

    switch (scale) {
        case 0:
            scale = "";
            break;
        case 1:
            scale = "n";
            break;
        case 2:
            scale = "µ";
            break;
        case 3:
            scale = "m";
            break;
        case 4:
            scale = "";
            break;
        case 5:
            scale = "k";
            break;
        case 6:
            scale = "M";
            break;
        default:
            scale = "";
            break;
    }
    if (overload) {
        return measure + " **OVERLOAD** " + scale + units;
    }
    else {
        var digits = (Number.isInteger(decimal) && decimal >= 0 && decimal < 7) ? measurement.toFixed(decimal) : String(measurement);
        return measure + digits + " " + scale + units;
    }
}

function parseResponse(buffer, timestamp) {
    let value = new DataView(buffer);
    var measurement = NaN;

    // See README.md on https://github.com/DeanCording/owonb35
    var func = (value.getUint16(0, true) >> 6) & 0x0f;
    var decimal = value.getUint8(0) & 0x07;
    var scale = (value.getUint8(0) >> 3) & 0x07;
    var flags = value.getUint16(2, true);
    var uint16val = value.getUint16(4, true);
    // Signed magnitude: most significant bit is the sign
    if ((uint16val & 0x8000) == 0) {
        measurement = uint16val / Math.pow(10.0, decimal);
    } else {
        measurement = -1.0 * (uint16val & 0x7fff) / Math.pow(10.0, decimal);
    }
    var overload = (decimal == 0x07);

    var normalization = 1.0;
    switch (scale) {
        case 0:
            normalization = 1.0;
            break;
        case 1:
            normalization = 0.000000001;
            break;
        case 2:
            normalization = 0.000001;
            break;
        case 3:
            normalization = 0.001;
            break;
        case 4:
            normalization = 1.0;
            break;
        case 5:
            normalization = 1000.0;
            break;
        case 6:
            normalization = 1000000.0;
            break;
    }
    var functionDesc = '';
    switch (func) {
        case DCV:
            functionDesc = "Voltage (DC) - V";
            break;
        case ACV:
            functionDesc = "Voltage (AC) - V";
            break;
        case DCA:
            functionDesc = "Current (DC) - A"
            break;
        case ACA:
            functionDesc = "Current (AC) - A"
            break;
        case Ohm:
            functionDesc = "Resistance - Ohms"
            break;
        case Cap:
            functionDesc = "Capacitance - F"
            break;
        case Hz:
            functionDesc = "Frequency - Hz"
            break;
        case Duty:
            functionDesc = "Duty cycle - %"
            break;
        case TempC:
            functionDesc = "Temperature - °C"
            break;
        case TempF:
            functionDesc = "Temperature - °F";
            break;
        case Diode:
            functionDesc = "Diode - V";
            break;
        case Continuity:
            functionDesc = "Continuity - Ohms";
            break;
        case hFE:
            functionDesc = "hFE";
            break;
        default:
            functionDesc = "?";
            break;
    }

    btState.parsedResponse = {
        "Function": func,
        "Function description": functionDesc,
        "Measurement": measurement,
        "Scale": scale,
        "Overload": overload,
        "Timestamp": timestamp,
        "Value": measurement * normalization,
        "DateTime": new Date(),
        "Decimal": decimal,
        "Hold": (flags & 0x01) != 0,
        "Relative": (flags & 0x02) != 0,
        "AutoRange": (flags & 0x04) != 0,
        "LowBattery": (flags & 0x08) != 0,
        "Min": (flags & 0x10) != 0,
        "Max": (flags & 0x20) != 0
    };
    btState.formattedResponse = formatParsedResponse(func, measurement, scale, overload, decimal);
}


/**
 * This function will succeed only if called as a consequence of a user-gesture
 * E.g. button click. This is due to BlueTooth API security model.
 * */
async function btPairDevice() {
    btState.state = State.CONNECTING;
    log.debug("btPairDevice()");
    try {
        if (typeof (navigator.bluetooth?.getAvailability) == 'function') {
            const availability = await navigator.bluetooth.getAvailability();
            if (!availability) {
                log.error("Bluetooth not available in browser.");
                throw new Error("Browser does not provide bluetooth");
            }
        }
        var request = { optionalServices: [BlueToothOWON.ServiceUuid] };
        var filters = btState.options?.deviceFilters;
        if (Array.isArray(filters) && filters.length > 0) {
            request.filters = filters;
        } else {
            request.acceptAllDevices = true;
        }
        var device = await navigator.bluetooth.requestDevice(request);
        btState.btDevice = device;
        btState.state = State.DEVICE_PAIRED;
        log.info("Bluetooth device " + device.name + " connected.");
    }
    catch (err) {
        log.warn("** error while connecting: " + err.message);
        btState.btService = null;
        if (btState.charRead != null) {
            try {
                btState.charRead.stopNotifications();
            } catch (error) { }
        }
        btState.charRead = null;
        btState.state = State.ERROR;
        btState.stats["exceptions"]++;
    }
}

async function fakePairDevice() {
    btState.state = State.CONNECTING;
    log.debug("fakePairDevice()");
    try {
        var device = { name: "FakeBTDevice", gatt: { connected: true } };
        btState.btDevice = device;
        btState.state = State.DEVICE_PAIRED;
        log.info("Bluetooth device " + device.name + " connected.");
        await utils.sleep(50);
    }
    catch (err) {
        log.warn("** error while connecting: " + err.message);
        btState.btService = null;
        btState.charRead = null;
        btState.state = State.ERROR;
        btState.stats["exceptions"]++;
    }
}

/**
 * Once the device is available, initialize the service and the 2 characteristics needed.
 * */
async function btSubscribe() {
    try {
        btState.state = State.SUBSCRIBING;
        btState.stats["subcribes"]++;
        let device = btState.btDevice;
        let server = null;

        if (!device?.gatt?.connected) {
            log.debug(`Connecting to GATT Server on ${device.name}...`);
            device.addEventListener('gattserverdisconnected', onDisconnected);
            server = await device.gatt.connect();
            log.debug('> Found GATT server');
        }
        else {
            log.debug('GATT already connected');
            server = device.gatt;
        }

        btState.btService = await server.getPrimaryService(BlueToothOWON.ServiceUuid);
        if (btState.btService == null)
            throw new Error("GATT Service request failed");
        log.debug('> Found Owon service');
        releaseCharacteristic(); // drop the handler of a previous subscription
        btState.charRead = await btState.btService.getCharacteristic(BlueToothOWON.NotificationsUuid);
        log.debug('> Found notifications characteristic');
        btState.response = null;
        btState.charRead.addEventListener('characteristicvaluechanged', handleNotifications);
        await btState.charRead.startNotifications();
        log.info('> Bluetooth interfaces ready.');
        btState.stats["last_connect"] = new Date().toISOString();
        btState.state = State.METER_INIT;
    }
    catch (err) {
        log.warn("** error while subscribing: " + err.message);
        if (btState.charRead != null) {
            try {
                if (btState.btDevice?.gatt?.connected) {
                    btState.charRead.stopNotifications();
                }
                btState.btDevice?.gatt.disconnect();
            } catch (error) { }
        }
        releaseCharacteristic();
        btState.state = State.DEVICE_PAIRED;
        btState.stats["exceptions"]++;
    }
}

async function fakeSubscribe() {
    try {
        btState.state = State.SUBSCRIBING;
        btState.stats["subcribes"]++;
        let device = btState.btDevice;
        let server = null;

        if (!device?.gatt?.connected) {
            log.debug(`Connecting to GATT Server on ${device.name}...`);
            device['gatt']['connected'] = true;
            log.debug('> Found GATT server');
        }
        else {
            log.debug('GATT already connected');
            server = device.gatt;
        }

        btState.btService = {};
        log.debug('> Found Serial service');
        btState.charRead = {};
        log.debug('> Found read characteristic');
        btState.response = null;
        log.info('> Bluetooth interfaces ready.');
        btState.stats["last_connect"] = new Date().toISOString();
        startFakeNotifications();
        await utils.sleep(10);
        btState.state = State.METER_INIT;
    }
    catch (err) {
        log.warn("** error while subscribing: " + err.message);
        btState.charRead = null;
        btState.state = State.DEVICE_PAIRED;
        btState.stats["exceptions"]++;
    }
}


var fakeTimer = null;
var fakeCounter = 0;

/**
 * Simulation: emits a DC voltage notification (sine wave, +/-5.000 V) every 100 ms
 * */
function startFakeNotifications() {
    stopFakeNotifications();
    fakeTimer = setInterval(() => {
        var millivolts = Math.round(5000 * Math.sin(fakeCounter++ / 10.0));
        var digits = Math.abs(millivolts) | (millivolts < 0 ? 0x8000 : 0);
        var view = new DataView(new ArrayBuffer(PACKET_SIZE));
        view.setUint16(0, (DCV << 6) | (4 << 3) | 3, true); // DCV, unit scale, 3 decimals
        view.setUint16(2, 0x04, true); // autorange
        view.setUint16(4, digits, true);
        handleNotifications({ target: { value: view }, timeStamp: Date.now() });
    }, 100);
}

function stopFakeNotifications() {
    if (fakeTimer != null) {
        clearInterval(fakeTimer);
        fakeTimer = null;
    }
}

function SetSimulation(value) {
    simulation = value;
}

/**
 * Enables or disable writing the notifications into a local storage file
 * @param {boolean} value 
 */
function SetPacketLog(value) {
    logging = value;
}
module.exports = {
    stateMachine, SetSimulation, btState, State, SetPacketLog, OnMeasurement, parseResponse, formatParsedResponse,
    // For tests only
    onDisconnected, startFakeNotifications, stopFakeNotifications
};