const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const script = fs.readFileSync(path.join(__dirname, "Numarkered-NS6.scripts.js"), "utf8");
const start = script.indexOf("NumarkeredNS6.libraryNavigationRequest = 0;");
const end = script.indexOf("NumarkeredNS6.toggleDeckLayout =", start);
assert.ok(start >= 0 && end > start);

function createNavigation(focusFailures = 0) {
    const values = {
        "[Tab],library": 0,
        "[Skin],show_library_sidebar": 1,
        "[Library],focused_widget": 0,
    };
    const pending = [];
    const leds = {};
    const logs = [];
    const context = {
        print: (message) => logs.push(message),
        engine: {
            getValue: (group, key) => values[group + "," + key] || 0,
            setValue: (group, key, value) => {
                if (group === "[Library]" && key === "focused_widget" && focusFailures > 0) {
                    --focusFailures;
                    return;
                }
                values[group + "," + key] = value;
                if (group === "[Tab]" && key === "overview" && value) {
                    values["[Tab],library"] = 0;
                }
            },
        },
        NumarkeredNS6: {
            navTarget: 3,
            beginOneShot: (_, callback) => pending.push(callback),
            sendLed: (_, control, value) => { leds[control] = value; },
        },
    };
    vm.runInNewContext(script.slice(start, end), context);
    return {
        nav: context.NumarkeredNS6,
        values,
        leds,
        logs,
        flush: () => { while (pending.length) { pending.shift()(); } },
    };
}

{
    const {nav, values, leds, flush} = createNavigation();
    nav.updateNavLEDs();
    assert.equal(leds[0x05], 0);
    assert.equal(leds[0x03], 0);
    assert.equal(leds[0x04], 0);
    nav.toggleBrowser();
    flush();
    assert.equal(values["[Tab],library"], 1);
    assert.equal(values["[Library],focused_widget"], 3);
    assert.equal(leds[0x05], 0x7F);
    nav.toggleBrowser();
    flush();
    assert.equal(values["[Tab],library"], 0);
    assert.equal(leds[0x05], 0);
}
{
    const {nav, values, leds, flush} = createNavigation();
    nav.toggleSidebar();
    flush();
    assert.equal(values["[Tab],library"], 1);
    assert.equal(values["[Library],focused_widget"], 2);
    assert.equal(leds[0x03], 0x7F);
    nav.alternateLibraryFocus();
    flush();
    assert.equal(values["[Library],focused_widget"], 3);
    assert.equal(leds[0x03], 0x7F);
    nav.alternateLibraryFocus();
    flush();
    assert.equal(values["[Library],focused_widget"], 2);
    nav.toggleSidebar();
    flush();
    assert.equal(values["[Skin],show_library_sidebar"], 0);
    assert.equal(values["[Library],focused_widget"], 3);
    assert.equal(leds[0x03], 0);
    nav.alternateLibraryFocus();
    flush();
    assert.equal(values["[Library],focused_widget"], 3);
}
{
    const {nav, values, flush} = createNavigation();
    nav.toggleSidebar();
    nav.alternateLibraryFocus();
    flush();
    assert.equal(values["[Library],focused_widget"], 3);
    nav.toggleSidebar();
    nav.toggleBrowser();
    flush();
    assert.equal(values["[Tab],library"], 0);
    assert.equal(values["[Library],focused_widget"], 3);
}
{
    const {nav, values, logs, flush} = createNavigation(1);
    nav.toggleSidebar();
    nav.updateNavLEDs();
    assert.equal(nav.navTarget, 2);
    flush();
    assert.equal(values["[Library],focused_widget"], 2);
    assert.equal(nav.libraryFocusPending, false);
    assert.equal(logs.length, 0);
}
{
    const {nav, logs, flush} = createNavigation(2);
    nav.toggleSidebar();
    flush();
    assert.equal(logs.length, 1);
    assert.equal(nav.libraryFocusPending, false);
}
console.log("Navegação e LEDs validados em simulação.");
