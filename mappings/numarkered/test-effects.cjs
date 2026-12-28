const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const script = fs.readFileSync(path.join(__dirname, "Numarkered-NS6.scripts.js"), "utf8");
const start = script.indexOf("NumarkeredNS6.toggleEffects =");
const end = script.indexOf("// =======================================================", start);
assert.ok(start >= 0 && end > start);
let visible = 0;
const context = {
    print: () => {},
    NumarkeredNS6: {},
    engine: {
        getValue: (group, key) => {
            assert.equal(group, "[Skin]");
            assert.equal(key, "show_effects");
            return visible;
        },
        setValue: (group, key, value) => {
            assert.equal(group, "[Skin]");
            assert.equal(key, "show_effects");
            visible = value;
        },
    },
};
vm.runInNewContext(script.slice(start, end), context);
const toggle = context.NumarkeredNS6.toggleEffects;
toggle(0, 0x30, 127);
assert.equal(visible, 1);
toggle(0, 0x30, 0);
assert.equal(visible, 1);
toggle(0, 0x30, 127);
assert.equal(visible, 0);
console.log("Painel FX validado em simulação.");
