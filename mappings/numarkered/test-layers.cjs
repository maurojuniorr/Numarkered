const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const script = fs.readFileSync(path.join(__dirname, "Numarkered-NS6.scripts.js"), "utf8");
const values = {layer_left: 0, layer_right: 1};
const callbacks = {};
const leds = {};
const refreshed = [];
const context = {
    NumarkeredNS6: {
        refreshDeckLeds: (deck) => refreshed.push(deck),
        updateBpmMeter: () => {},
    },
    engine: {
        makeConnection: (_, key, callback) => {
            callbacks[key] = callback;
            return {trigger: () => callback(values[key]), disconnect: () => delete callbacks[key]};
        },
        setValue: (_, key, value) => {
            if (values[key] !== value) {
                values[key] = value;
                if (callbacks[key]) { callbacks[key](value); }
            }
        },
    },
    midi: {sendShortMsg: (_, key, value) => { leds[key] = value; }},
    components: {Button: function(options) { Object.assign(this, options); }},
};
const layerStart = script.indexOf("NumarkeredNS6.deckLayerConnections =");
const layerEnd = script.indexOf("NumarkeredNS6.MixerTemplate =", layerStart);
const switchesStart = script.indexOf("    // The NS6 sends the physical switch position");
const switchesEnd = script.indexOf("    this.channelInputSwitcher1", switchesStart);
assert.ok(layerStart >= 0 && layerEnd > layerStart && switchesStart >= 0 && switchesEnd > switchesStart);
vm.runInNewContext(script.slice(layerStart, layerEnd), context);
const mixer = {};
vm.runInNewContext("(function() {" + script.slice(switchesStart, switchesEnd) + "}).call(mixer)", {...context, mixer});
context.NumarkeredNS6.connectDeckLayers();
assert.equal(context.NumarkeredNS6.leftDeck, 1);
assert.equal(context.NumarkeredNS6.rightDeck, 4);
mixer.deckChangeL.input(0, 0x50, 127);
assert.equal(values.layer_left, 1);
assert.equal(context.NumarkeredNS6.leftDeck, 3);
assert.equal(leds[0x50], 127);
mixer.deckChangeR.input(0, 0x51, 0);
assert.equal(context.NumarkeredNS6.rightDeck, 2);
assert.equal(leds[0x51], 0);
context.engine.setValue("[Skin]", "layer_left", 0);
assert.equal(context.NumarkeredNS6.leftDeck, 1);
assert.equal(leds[0x50], 0);
assert.deepEqual(refreshed, [1, 4, 3, 2, 1]);
context.NumarkeredNS6.deckLayerConnections.forEach((connection) => connection.disconnect());
assert.equal(Object.keys(callbacks).length, 0);
console.log("Camadas e LEDs validados em simulação.");
