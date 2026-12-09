const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Exercise the dashboard's actual BLE update effect without a native runtime.
const source = fs.readFileSync('src/screens/DashboardScreen.jsx', 'utf8');
const start = source.indexOf('    // Effect to update UI');
const body = source.slice(source.indexOf('useEffect(() => {', start) + 17,
    source.indexOf('    }, [sensorData, connectedDevice]);', start));
function update(sensorData) {
    let data = { temperature: null, pm25: null };
    vm.runInNewContext(`(() => {${body}})()`, {
        connectedDevice: {}, sensorData,
        setData: fn => { data = fn(data); },
    });
    return data;
}
assert.equal(update({ temp: 21, pm25: 8, lat: 0, lon: 0, gpsStatus: 'unavailable' }).pm25, 8);
assert.match(update({ temp: 21, gpsStatus: 'unavailable' }).location, /Sin señal GPS/);
assert.equal(update({ temp: 21, lat: 0, lon: -5, gpsStatus: 'real' }).location, '0.00000, -5.00000');
assert.match(update({ temp: 21, lat: 43, lon: -5, gpsStatus: 'simulated' }).location, /Simulado/);
assert.match(update({ temp: 21, lat: 43, lon: -5, gpsStatus: 'stale' }).location, /Última posición/);
assert.equal(update({ status: 'searching_gps', temp: 21, pm25: 8 }).pm25, 8);
console.log('GPS dashboard: six regression checks passed.');
