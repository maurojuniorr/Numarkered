// Mixxx resolves this script prefix from QJSEngine's global object.
// eslint-disable-next-line no-var
var NumarkeredNS6 = {};

// =======================================================
// Global state and safeguards
// =======================================================
NumarkeredNS6.isBooting = true; // Ignore controller feedback during startup.
NumarkeredNS6.animTimer = 0;
NumarkeredNS6.parachuteTimer = 0;
NumarkeredNS6.startupWakeTimer = 0;
NumarkeredNS6.blinkTimer = 0;
NumarkeredNS6.displayTimer = 0;
NumarkeredNS6.navTimer = 0;
NumarkeredNS6.pendingTimers = [];
NumarkeredNS6.shuttingDown = false;
NumarkeredNS6.beginOneShot = function(delay, callback, onCancel) {
    const pending = {id: 0, onCancel: onCancel};
    pending.id = engine.beginTimer(delay, function() {
        const index = NumarkeredNS6.pendingTimers.indexOf(pending);
        if (index === -1) { return; }
        NumarkeredNS6.pendingTimers.splice(index, 1);
        if (!NumarkeredNS6.shuttingDown) { callback(); }
    }, true);
    NumarkeredNS6.pendingTimers.push(pending);
};
NumarkeredNS6.ledCache = {};
NumarkeredNS6.ledRefreshMs = 2000;
NumarkeredNS6.sendLed = function(status, control, value) {
    const key = `${status  }:${  control}`;
    const now = Date.now();
    const previous = NumarkeredNS6.ledCache[key];
    if (previous && previous.value === value && now - previous.sentAt < NumarkeredNS6.ledRefreshMs) { return; }
    midi.sendShortMsg(status, control, value);
    NumarkeredNS6.ledCache[key] = {value: value, sentAt: now};
};
NumarkeredNS6.refreshDeckLeds = function(deckNum) {
    const deck = NumarkeredNS6.Decks[deckNum];
    if (!deck) { return; }
    const status = 0xB0 + deck.midiChannel;
    delete NumarkeredNS6.ledCache[`${status  }:7`];
    delete NumarkeredNS6.ledCache[`${status  }:8`];
    delete NumarkeredNS6.ledCache[`${status  }:9`];
    NumarkeredNS6.updatePlayCueLEDs(deckNum, deck.midiChannel);
    NumarkeredNS6.updateSyncLED(deckNum, deck.midiChannel);
};
NumarkeredNS6.crossfaderChanged = false;
NumarkeredNS6.activePFLDeck = 0;

NumarkeredNS6.Decks = [];
NumarkeredNS6.jogMSB = [0, 0, 0, 0, 0];
NumarkeredNS6.jogLSB = [0, 0, 0, 0, 0];
NumarkeredNS6.lastJogValue = [-1, -1, -1, -1, -1];
// Short diagnostic counters: report at touch release instead of logging every
// high-rate jog packet. This makes it possible to compare Mixxx's input path
// with the raw MIDI Monitor trace without flooding the log during scratching.
NumarkeredNS6.jogMidiDiag = [null, null, null, null, null];
// Keep a tiny raw MIDI window and print it only when the reconstructed jog
// position has an outlier. This helps separate incoming CC jumps from pairing
// effects when combining the 7-bit MSB/LSB values.
NumarkeredNS6.jogTraceDeltaThreshold = 96;
NumarkeredNS6.jogTraceHistoryLength = 12;
NumarkeredNS6.jogTraceFutureEvents = 6;
NumarkeredNS6.debug = false;
NumarkeredNS6.recordJogMidiTrace = function(diag, ctrl, val, fullValue, delta) {
    if (!diag) { return; }
    const entry = `${Date.now() - diag.startedAt  }ms ${
        ctrl === 0x00 ? "MSB" : "LSB"  }=${  val
    } pos=${  fullValue  }${delta === null ? "" : ` d=${  delta}`}`;
    diag.rawEventHistory.push(entry);
    if (diag.rawEventHistory.length > NumarkeredNS6.jogTraceHistoryLength) { diag.rawEventHistory.shift(); }
    if (diag.pendingRawTrace) {
        diag.pendingRawTrace.push(entry);
        diag.pendingRawTraceEvents--;
        if (diag.pendingRawTraceEvents <= 0) { NumarkeredNS6.flushJogMidiTrace(diag); }
    }
};
NumarkeredNS6.flushJogMidiTrace = function(diag) {
    if (!diag || !diag.pendingRawTrace) { return; }
    if (NumarkeredNS6.debug) {
        print(`NS6 jog raw delta trace deck=${  diag.deckNum  } sequence=${  diag.pendingRawTrace.join(" | ")}`);
    }
    diag.pendingRawTrace = null;
    diag.pendingRawTraceEvents = 0;
};
NumarkeredNS6.lastJogRingValue = [0, 0, 0, 0, 0];
NumarkeredNS6.lastTouchStripValue = [null, 0, 0, 0, 0];
NumarkeredNS6.deckLoopMode = [null, true, true, true, true];
NumarkeredNS6.harmonicSyncActive = [null, false, false, false, false];
NumarkeredNS6.isProcessingHarmonic = [null, false, false, false, false];
// Common Serato-style tempo ranges: fine beatmatching, wider correction,
// and an extended range for large tempo changes.
NumarkeredNS6.rateRanges = [0.08, 0.16, 0.50];
// Fine pitch keeps the current rate as its anchor and applies a fraction of
// each physical fader movement.
NumarkeredNS6.finePitchSensitivity = 0.25;
NumarkeredNS6.finePitchParameterStep = function(currentParameter, previousFaderParameter, nextFaderParameter, sensitivity) {
    if (previousFaderParameter === undefined) { return currentParameter; }
    return Math.max(0, Math.min(1, currentParameter + (nextFaderParameter - previousFaderParameter) * sensitivity));
};
// On the original NS6, CC 0x3C / 0x3D drive the pitch-up/down arrows.
// The NS6II uses different Note On LEDs, so do not copy its 0x09/0x0A protocol.
NumarkeredNS6.pitchTakeoverLED = {OFF: 0x00, DIM: 0x40, FULL: 0x7F, UP: 0x3C, DOWN: 0x3D};
NumarkeredNS6.pitchSyncToleranceBpm = 0.02;
NumarkeredNS6.pitchSyncArrowValues = function(deckBpm, otherDeckBpm) {
    const off = NumarkeredNS6.pitchTakeoverLED.OFF;
    if (deckBpm <= 0 || otherDeckBpm <= 0) { return {up: off, down: off}; }
    const difference = deckBpm - otherDeckBpm;
    if (Math.abs(difference) <= NumarkeredNS6.pitchSyncToleranceBpm) { return {up: off, down: off}; }
    const brightness = Math.abs(difference) < 0.10 ? NumarkeredNS6.pitchTakeoverLED.DIM : NumarkeredNS6.pitchTakeoverLED.FULL;
    // The NS6's physical arrows are wired with the opposite orientation to
    // Mixxx's signed effective-BPM difference; this mapping follows the
    // direction confirmed against the controller's pitch-bend arrows.
    return difference < 0 ? {up: off, down: brightness} : {up: brightness, down: off};
};
// Map Mixxx channel groups to deck numbers.
NumarkeredNS6.groupToDeck = {"[Channel1]": 1, "[Channel2]": 2, "[Channel3]": 3, "[Channel4]": 4};
// Mixxx Preferences > Controllers > Numark NS6 > Start Time. Zero preserves
// the mapping's existing instant PLAY behavior; positive values use softStart.
const configuredPlayStartFactor = (typeof engine.getSetting === "function")
    ? Number(engine.getSetting("playStartFactor")) : 0;
NumarkeredNS6.playStartFactor = isFinite(configuredPlayStartFactor) ? configuredPlayStartFactor : 0;
NumarkeredNS6.toggleDeckPlay = function(deckNum, group) {
    const deck = NumarkeredNS6.Decks[deckNum];
    if (deck && deck.cuePressed && engine.getValue(group, "play") > 0 &&
            engine.getValue(group, "play_latched") === 0) {
        engine.setValue(group, "play", 0);
        deck.transportWantsPlay = true;
        return;
    }
    const currentlyPlaying = deck && typeof deck.transportWantsPlay === "boolean"
        ? deck.transportWantsPlay : engine.getValue(group, "play") > 0;
    print(`NS6 PLAY toggle deck=${  deckNum  } live=${  engine.getValue(group, "play") > 0 ? 1 : 0
    } intent=${  currentlyPlaying ? 1 : 0  } action=${  currentlyPlaying ? "pause" : "start"}`);
    if (currentlyPlaying) {
        if (deck) { deck.transportWantsPlay = false; }
        engine.setValue(group, "play", 0);
    } else if (NumarkeredNS6.playStartFactor > 0) {
        if (deck) { deck.transportWantsPlay = true; }
        engine.softStart(deckNum, true, NumarkeredNS6.playStartFactor);
    } else {
        if (deck) { deck.transportWantsPlay = true; }
        engine.setValue(group, "play", 1);
    }
};
NumarkeredNS6.resetTransportIntentForCue = function(deck) {
    if (!deck) { return; }
    deck.transportWantsPlay = false;
    deck.scratchResumeIntent = false;
    deck.wasPlayingBeforeScratch = false;
};
NumarkeredNS6.syncTransportIntentAfterTrackLoad = function(deck, group) {
    if (!deck) { return; }
    const playing = engine.getValue(group, "play") > 0;
    deck.transportWantsPlay = playing;
    deck.scratchResumeIntent = playing;
    deck.wasPlayingBeforeScratch = playing;
    print(`NS6 transport sync after track load deck=${  deck.deckNum  } play=${  playing ? 1 : 0}`);
};
NumarkeredNS6.syncTransportIntentAfterCue = function(deck, group) {
    if (!deck) { return; }
    if (deck.cueIntentSyncTimer !== undefined && deck.cueIntentSyncTimer !== 0) {
        engine.stopTimer(deck.cueIntentSyncTimer);
    }
    deck.cueIntentSyncTimer = engine.beginTimer(120, function() {
        deck.cueIntentSyncTimer = 0;
        const playing = engine.getValue(group, "play") > 0;
        deck.transportWantsPlay = playing;
        deck.scratchResumeIntent = playing;
        deck.wasPlayingBeforeScratch = playing;
        print(`NS6 cue transport sync deck=${  deck.deckNum  } play=${  playing ? 1 : 0}`);
    }, true);
};
// PFL buttons 1-4 map directly to Mixxx decks 1-4.
NumarkeredNS6.pflGroupMap = {1: 1, 2: 2, 3: 3, 4: 4};
NumarkeredNS6.pflGroupForChannel = function(channel) {
    return `[Channel${  NumarkeredNS6.pflGroupMap[channel] || channel  }]`;
};

// The NS6 PFL buttons latch: Note On selects the deck and the next Note Off clears it.
NumarkeredNS6.setPFL = function(channel, enabled) {
    const group = NumarkeredNS6.pflGroupForChannel(channel);
    if (enabled) {
        for (let deckNum = 1; deckNum <= 4; deckNum++) {
            const deckGroup = `[Channel${  deckNum  }]`;
            engine.setValue(deckGroup, "pfl", deckGroup === group ? 1 : 0);
        }
        NumarkeredNS6.activePFLDeck = NumarkeredNS6.pflGroupMap[channel];
    } else {
        engine.setValue(group, "pfl", 0);
        if (NumarkeredNS6.activePFLDeck === NumarkeredNS6.pflGroupMap[channel]) { NumarkeredNS6.activePFLDeck = 0; }
    }
};
NumarkeredNS6.pflButtonInput = function(channel, value, status) {
    const message = status & 0xF0;
    if (message === 0x90 && value > 0) {
        NumarkeredNS6.setPFL(channel, true);
    } else if (message === 0x80 || (message === 0x90 && value === 0)) {
        NumarkeredNS6.setPFL(channel, false);
    }
};

NumarkeredNS6.blinkState = 0;
NumarkeredNS6.blinkInterval = 1000;
NumarkeredNS6.encoderResolution = 0.05;
NumarkeredNS6.resetHotCuePageOnTrackLoad = true;
NumarkeredNS6.cueReverseRoll = true;
NumarkeredNS6.hotcuePageIndexBehavior = true;

// The NS6 sends 14-bit platter positions. A virtual resolution of 2,048 ticks
// per physical rotation gives a natural scratch response in Mixxx.
NumarkeredNS6.scratchSettings = {"alpha": 1.0/8, "beta": (1.0/8)/32, "jogResolution": 2048, "vinylSpeed": 33.33};
// Mixxx Preferences > Controllers > Numark NS6 > Scratch Sensitivity.
const configuredScratchSensitivity = (typeof engine.getSetting === "function")
    ? Number(engine.getSetting("scratchSensitivity")) : 50;
NumarkeredNS6.scratchSensitivity = isFinite(configuredScratchSensitivity)
    ? Math.max(25, Math.min(100, configuredScratchSensitivity)) : 50;
NumarkeredNS6.scratchDeltaForDjaySensitivity = function(delta) {
    return delta * (NumarkeredNS6.scratchSensitivity / 100);
};
// In 5 ms, 768 steps would exceed 560 RPM. Larger jumps are USB noise rather
// than plausible platter movement.
NumarkeredNS6.maxJogDelta = 768;
NumarkeredNS6.pitchBendSensitivity = 5; // Lower values produce stronger pitch bends.
NumarkeredNS6.repairPlayRelease = function(deck, group, ctrl, value) {
    if (!deck.playPressed) { return; }
    deck.playPressed = false;
    print(`NS6 play malformed Note Off deck=${  deck.deckNum  } bytes=${  ctrl  }/${  value}`);
};
// The NS6 can also emit the same malformed 0x8n 0x7D 0x7D packet instead of
// the jog touch Note Off (0x8n 0x2C 0x00). Either Note Off ends the touch;
// movement is not required because a stationary hold must release too. This
// shares the existing XML binding with the PLAY release repair and ignores
// unrelated Bn 7D 7D control-change packets.
NumarkeredNS6.repairMalformedJogRelease = function(deck, ctrl, value, group) {
    if (!deck || !deck.jogTouched) { return false; }
    print(`NS6 jog malformed Note Off deck=${  deck.deckNum  } bytes=${  ctrl  }/${  value}`);
    NumarkeredNS6.jogTouch14bit(0, ctrl, 0, 0, group);
    return true;
};
// The controller can emit the same malformed 0x8n 0x7D 0x7D packet for
// PLAY, CUE, or jog-touch release. Route it once and repair whichever latches
// are active instead of registering two XML handlers for the same MIDI bytes.
NumarkeredNS6.repairMalformedTransportRelease = function(deck, group, ctrl, value) {
    if (!deck) { return; }
    if (deck.cuePressed && typeof deck.releaseCue === "function") {
        print(`NS6 cue malformed Note Off deck=${  deck.deckNum  } bytes=${  ctrl  }/${  value}`);
        deck.releaseCue(group, "repaired");
    }
    NumarkeredNS6.repairPlayRelease(deck, group, ctrl, value);
    NumarkeredNS6.repairMalformedJogRelease(deck, ctrl, value, group);
};
// Filter electrical/software duplicate Note Owns only when they arrive almost
// simultaneously. A later Note On can be a fast new tap even if the prior
// Note Off was delayed or lost by the device/USB path.
NumarkeredNS6.acceptPlayPress = function(deck, now) {
    if (deck.playPressed && now - deck.lastPlayPressAt < 50) { return false; }
    deck.playPressed = true;
    deck.lastPlayPressAt = now;
    return true;
};
// The NS6 may continue sending platter positions after touch note-off. Handoff
// occurs only after this interval without a valid position update.
NumarkeredNS6.scratchReleaseDelayMs = 60;
NumarkeredNS6.scratchPlaybackRecoveryMs = 100;
// Match Mixstream Pro's default threshold for continuing a forward or reverse
// platter spin after touch-off (Mixxx speed units).
NumarkeredNS6.spinReleaseRateThreshold = 1.5;
NumarkeredNS6.backspinRampStartRate = 0.75;
NumarkeredNS6.backspinAccelerationWindowMs = 120;
// A fast release is only a spin candidate. Confirm real platter travel after
// touch-off; brief flicks hand playback back on the short quiet interval.
NumarkeredNS6.spinCandidateQuietMs = 100;
NumarkeredNS6.spinMinCoastMs = 100;
NumarkeredNS6.spinMinCoastDelta = 32;
NumarkeredNS6.recordJogRate = function(deck, rate, now) {
    if (!deck.jogRateSamples) { deck.jogRateSamples = []; }
    deck.jogRateSamples.push({rate: rate, time: now});
    const cutoff = now - NumarkeredNS6.backspinAccelerationWindowMs;
    while (deck.jogRateSamples.length > 2 && deck.jogRateSamples[0].time < cutoff) { deck.jogRateSamples.shift(); }
};
NumarkeredNS6.getJogAcceleration = function(deck) {
    const samples = deck.jogRateSamples || [];
    if (samples.length < 2) { return null; }
    const first = samples[0], last = samples[samples.length - 1];
    const elapsed = last.time - first.time;
    if (elapsed <= 0 || elapsed > NumarkeredNS6.backspinAccelerationWindowMs) { return null; }
    return (last.rate - first.rate) * 1000 / elapsed;
};

// Volume faders use full 14-bit values. Permit real large moves, especially
// the final travel to zero; rejecting a large MSB delta leaves a stale MSB
// combined with new LSB packets and can make the fader jump back up.
NumarkeredNS6.reconnectBurst = (function() {
    let pendingZeros = {};
    let zeroControls = {};
    const lastValues = {};
    let settleTimer = 0;
    let activeTimer = 0;
    let active = false;
    let hasSeenPosition = false;

    /**
     *
     */
    const flushZeros = function() {
        settleTimer = 0;
        const pending = pendingZeros;
        pendingZeros = {};
        zeroControls = {};
        Object.keys(pending).forEach(function(key) {
            pending[key]();
            lastValues[key] = 0;
        });
    };

    /**
     *
     */
    const finishBurst = function() {
        activeTimer = 0;
        active = false;
        flushZeros();
    };

    return {
        handle: function(key, value, apply) {
            if (active) {
                if (value !== 0) {
                    delete pendingZeros[key];
                    apply();
                    lastValues[key] = value;
                } else if (!Object.prototype.hasOwnProperty.call(lastValues, key) || lastValues[key] !== 0) {
                    pendingZeros[key] = apply;
                }
                return;
            }
            if (value !== 0) {
                hasSeenPosition = true;
                delete pendingZeros[key];
                delete zeroControls[key];
                if (Object.keys(zeroControls).length === 0 && settleTimer) {
                    engine.stopTimer(settleTimer);
                    settleTimer = 0;
                }
                apply();
                lastValues[key] = value;
                return;
            }
            if (!hasSeenPosition) {
                apply();
                lastValues[key] = value;
                return;
            }
            zeroControls[key] = true;
            if (!Object.prototype.hasOwnProperty.call(lastValues, key) || lastValues[key] !== 0) {
                pendingZeros[key] = apply;
            }
            if (Object.keys(zeroControls).length >= 8) {
                if (settleTimer) { engine.stopTimer(settleTimer); }
                settleTimer = 0;
                zeroControls = {};
                active = true;
                activeTimer = engine.beginTimer(100, finishBurst, true);
            } else if (!settleTimer) {
                settleTimer = engine.beginTimer(50, flushZeros, true);
            }
        },
        isActive: function() { return active; },
        cancel: function() {
            if (settleTimer) { engine.stopTimer(settleTimer); }
            if (activeTimer) { engine.stopTimer(activeTimer); }
            settleTimer = activeTimer = 0;
            pendingZeros = {};
            zeroControls = {};
            active = false;
            hasSeenPosition = false;
            Object.keys(lastValues).forEach(function(key) { delete lastValues[key]; });
        }
    };
})();

NumarkeredNS6.guardAnalogInput = function(key, value, apply) {
    NumarkeredNS6.reconnectBurst.handle(key, value, apply);
};

NumarkeredNS6.makeVolumeFader = function(channel) {
    const state = {msb: 0, lsb: 0, initialized: false};
    const write = function() {
        engine.setValue(`[Channel${  channel  }]`, "volume", ((state.msb << 7) | state.lsb) / 16383.0);
    };
    return {
        inputMSB: function(ch, ctrl, value) {
            state.msb = value;
            state.initialized = true;
            write();
        },
        inputLSB: function(ch, ctrl, value) {
            state.lsb = value;
            if (state.initialized) { write(); }
        },
    };
};
for (let volumeChannel = 1; volumeChannel <= 4; volumeChannel++) {
    NumarkeredNS6[`deck${  volumeChannel  }Volume`] = NumarkeredNS6.makeVolumeFader(volumeChannel);
    const fader = NumarkeredNS6[`deck${  volumeChannel  }Volume`];
    NumarkeredNS6[`deck${  volumeChannel  }VolumeMSB`] = function(ch, ctrl, value) { fader.inputMSB(ch, ctrl, value); };
    NumarkeredNS6[`deck${  volumeChannel  }VolumeLSB`] = function(ch, ctrl, value) { fader.inputLSB(ch, ctrl, value); };
}

NumarkeredNS6.absolute14Bit = function(group, key, transform) {
    const id = `14bit:${  group  }:${  key}`;
    const control = {
        msb: 0, lsb: 0, initialized: false,
        write: function() {
            const value = ((this.msb << 7) | this.lsb) / 16383.0;
            engine.setValue(group, key, transform ? transform(value) : value);
        },
        inputMSB: function(ch, ctrl, value) {
            this.msb = value;
            this.initialized = true;
            this.write();
        },
        inputLSB: function(ch, ctrl, value) {
            this.lsb = value;
            if (this.initialized) { this.write(); }
        }
    };
    const inputMSB = control.inputMSB;
    const inputLSB = control.inputLSB;
    control.inputMSB = function(ch, ctrl, value) {
        NumarkeredNS6.guardAnalogInput(`${  id  }:msb`, value, function() { inputMSB.call(control, ch, ctrl, value); });
    };
    control.inputLSB = function(ch, ctrl, value) {
        NumarkeredNS6.guardAnalogInput(`${  id  }:lsb`, value, function() { inputLSB.call(control, ch, ctrl, value); });
    };
    return control;
};

NumarkeredNS6.headMixPosition = NumarkeredNS6.absolute14Bit("[Master]", "headMix", function(value) { return (value * 2) - 1; });
NumarkeredNS6.headMixMSB = function(ch, ctrl, value) { NumarkeredNS6.headMixPosition.inputMSB(ch, ctrl, value); };
NumarkeredNS6.headMixLSB = function(ch, ctrl, value) { NumarkeredNS6.headMixPosition.inputLSB(ch, ctrl, value); };

NumarkeredNS6.filteredPot14Bit = function(options) {
    const pot = new components.Pot(options);
    const id = `filtered-pot:${  options.midi[0]  }:${  options.midi[1]}`;
    const inputMSB = pot.inputMSB;
    const inputLSB = pot.inputLSB;
    pot.inputMSB = function(ch, ctrl, value, status, group) {
        NumarkeredNS6.guardAnalogInput(`${  id  }:msb`, value, function() {
            inputMSB.call(pot, ch, ctrl, value, status, group);
        });
    };
    pot.inputLSB = function(ch, ctrl, value, status, group) {
        NumarkeredNS6.guardAnalogInput(`${  id  }:lsb`, value, function() {
            inputLSB.call(pot, ch, ctrl, value, status, group);
        });
    };
    return pot;
};

NumarkeredNS6.protectPotStartupState = function(pot) {
    const inputMSB = pot.inputMSB;
    const inputLSB = pot.inputLSB;
    const state = {initialized: false, msbArgs: null, lsbArgs: null, lastLSBArgs: null, timer: 0};
    /**
     *
     */
    const commit = function() {
        state.timer = 0;
        if (state.msbArgs) { inputMSB.apply(pot, state.msbArgs); }
        if (state.lsbArgs) {
            inputLSB.apply(pot, state.lsbArgs);
            state.lastLSBArgs = state.lsbArgs;
        }
        state.msbArgs = null;
        state.lsbArgs = null;
        state.initialized = true;
    };
    /**
     *
     */
    const stage = function() {
        if (state.timer) { engine.stopTimer(state.timer); }
        state.timer = engine.beginTimer(50, commit, true);
    };
    pot.inputMSB = function() {
        const args = Array.prototype.slice.call(arguments);
        if (!state.initialized || state.timer || args[2] === 0) {
            if (state.initialized && !state.timer && args[2] === 0) {
                state.lsbArgs = state.lastLSBArgs ? state.lastLSBArgs.slice() : args.slice();
                if (!state.lastLSBArgs) { state.lsbArgs[1] += 0x20; }
                state.lsbArgs[2] = 0;
            }
            state.msbArgs = args;
            stage();
            return;
        }
        return inputMSB.apply(pot, args);
    };
    pot.inputLSB = function() {
        const args = Array.prototype.slice.call(arguments);
        if (!state.initialized || state.timer) {
            state.lsbArgs = args;
            stage();
            return;
        }
        state.lastLSBArgs = args;
        return inputLSB.apply(pot, args);
    };
    pot.cancelStartupTimer = function() {
        if (state.timer) { engine.stopTimer(state.timer); }
        state.timer = 0;
    };
    const startupInputMSB = pot.inputMSB;
    const startupInputLSB = pot.inputLSB;
    pot.inputMSB = function() {
        const args = Array.prototype.slice.call(arguments);
        NumarkeredNS6.guardAnalogInput(`pitch:${  args[0]  }:${  args[1]}`, args[2], function() {
            startupInputMSB.apply(pot, args);
        });
    };
    pot.inputLSB = function() {
        const args = Array.prototype.slice.call(arguments);
        NumarkeredNS6.guardAnalogInput(`pitch:${  args[0]  }:${  args[1]}`, args[2], function() {
            startupInputLSB.apply(pot, args);
        });
    };
    return pot;
};

NumarkeredNS6.masterGain = function(ch, ctrl, value) {
    NumarkeredNS6.guardAnalogInput("masterGain", value, function() {
        engine.setParameter("[Master]", "gain", value <= 64 ? value / 128.0 : (value - 1) / 126.0);
    });
};
NumarkeredNS6.headGain = function(ch, ctrl, value) {
    NumarkeredNS6.guardAnalogInput("headGain", value, function() {
        engine.setParameter("[Master]", "headGain", value <= 64 ? value / 128.0 : (value - 1) / 126.0);
    });
};

// The NS6 X-Fader knob is the crossfader-slope control, separate from the
// crossfader's physical position (CC 7/39). Match the reciprocal scale used
// by Mixxx's crossfader preference slider.
NumarkeredNS6.xFaderCurveForMidiValue = function(value) {
    const normalized = Math.max(0, Math.min(127, value)) / 127.0;
    return 1000.0 / ((1.0 - normalized) * 999.0 + 1.0) - 1.0 + 0.6;
};
NumarkeredNS6.setXfaderCurve = function(channel, control, value) {
    NumarkeredNS6.guardAnalogInput("xfaderCurve", value, function() {
        NumarkeredNS6.applyXfaderCurve(value);
    });
};
NumarkeredNS6.applyXfaderCurve = function(value) {
    const curve = NumarkeredNS6.xFaderCurveForMidiValue(value);
    const calibration = Math.pow(0.5, 1.0 / curve);
    // Keep the non-scratch profile current so the existing contour switch
    // returns to the knob's latest setting.
    NumarkeredNS6.storedCrossfaderParams.xFaderCurve = curve;
    NumarkeredNS6.storedCrossfaderParams.xFaderCalibration = calibration;

    // Keep the scratch contour active while updating the saved regular curve.
    if (!(NumarkeredNS6.Mixer && NumarkeredNS6.Mixer.changeCrossfaderContour && NumarkeredNS6.Mixer.changeCrossfaderContour.state)) {
        engine.setValue("[Mixer Profile]", "xFaderCurve", curve);
        engine.setValue("[Mixer Profile]", "xFaderCalibration", calibration);
    }
};
// The physical crossfader remains its own 14-bit control on CC 7/39.
// Full-range and fast crossfader movement is valid input; spike filtering can
// otherwise reject a real endpoint and leave the crossfader stuck mid-travel.
NumarkeredNS6.crossfader = NumarkeredNS6.absolute14Bit("[Master]", "crossfader", function(value) {
    return (value * 2.0) - 1.0;
});
NumarkeredNS6.crossfaderMSB = function(channel, control, value) {
    NumarkeredNS6.crossfader.inputMSB(channel, control, value);
};
NumarkeredNS6.crossfaderLSB = function(channel, control, value) {
    NumarkeredNS6.crossfader.inputLSB(channel, control, value);
};
NumarkeredNS6.FXMixLeft = NumarkeredNS6.absolute14Bit("[EffectRack1_EffectUnit1]", "mix");
NumarkeredNS6.FXMixRight = NumarkeredNS6.absolute14Bit("[EffectRack1_EffectUnit2]", "mix");
NumarkeredNS6.FXMixLeftMSB = function(ch, ctrl, value) { NumarkeredNS6.FXMixLeft.inputMSB(ch, ctrl, value); };
NumarkeredNS6.FXMixLeftLSB = function(ch, ctrl, value) { NumarkeredNS6.FXMixLeft.inputLSB(ch, ctrl, value); };
NumarkeredNS6.FXMixRightMSB = function(ch, ctrl, value) { NumarkeredNS6.FXMixRight.inputMSB(ch, ctrl, value); };
NumarkeredNS6.FXMixRightLSB = function(ch, ctrl, value) { NumarkeredNS6.FXMixRight.inputLSB(ch, ctrl, value); };
// Replay the vendor initialization sequence for every session so the original
// NS6 enters control mode and accepts MIDI feedback.
NumarkeredNS6.SysExInit1 = [0xF0, 0x00, 0x01, 0x3F, 0x7F, 0x79, 0x50, 0x00, 0x10, 0x04, 0x01, 0x00, 0x00, 0x00, 0x04, 0x04, 0x0E, 0x0F, 0x00, 0x00, 0x0E, 0x05, 0x0F, 0x04, 0x0C, 0x06, 0x0B, 0x0F, 0x0D, 0x0C, 0xF7];
NumarkeredNS6.SysExInit2 = [0xF0, 0x00, 0x01, 0x3F, 0x7F, 0x79, 0x60, 0x00, 0x01, 0x49, 0x01, 0x00, 0x00, 0x00, 0x00, 0xF7];

NumarkeredNS6.scratchXFader = {xFaderMode: 0, xFaderCurve: 999.60, xFaderCalibration: 1.0};

NumarkeredNS6.toggleEffects = function(_channel, _control, value) {
    // Toggle the Numarkered effects panel only on button press.
    if (value > 0) {
        const visible = engine.getValue("[Skin]", "show_effects") > 0;
        engine.setValue("[Skin]", "show_effects", visible ? 0 : 1);
    }
};

// Panel states: 0 = hidden, 1 = both, 2 = FX1, 3 = FX2.
NumarkeredNS6.toggleFx1Panel = function(_channel, _control, value) {
    if (value > 0) {
        const current = engine.getValue("[Skin]", "show_effects");
        engine.setValue("[Skin]", "show_effects", [2, 3, 0, 1][current]);
    }
};
NumarkeredNS6.toggleFx2Panel = function(_channel, _control, value) {
    if (value > 0) {
        const current = engine.getValue("[Skin]", "show_effects");
        engine.setValue("[Skin]", "show_effects", [3, 2, 1, 0][current]);
    }
};

// =======================================================
// 🚥 PLAY, CUE, AND SYNC STATUS LEDs
// =======================================================

NumarkeredNS6.updatePlayCueLEDs = function(deckNum, midiChannel) {
    if (NumarkeredNS6.isBooting) { return; } // 🛡️ Bloqueia durante a animação
    // var group = "[Channel" + deckNum + "]";

    const deck = NumarkeredNS6.Decks[deckNum];
    if (!deck) { return; }

    const group = deck.group;
    const statusCC = 0xB0 + midiChannel;

    const trackLoaded = engine.getValue(group, "track_loaded") > 0;
    if (!trackLoaded) {
        NumarkeredNS6.sendLed(statusCC, 0x09, 0x00);
        NumarkeredNS6.sendLed(statusCC, 0x08, 0x00);
        return;
    }

    const isPlaying = engine.getValue(group, "play") > 0;
    const isCueing = engine.getValue(group, "cue_default") > 0;

    if (deck && deck.shiftButton && deck.shiftButton.state) {
        NumarkeredNS6.sendLed(statusCC, 0x09, isPlaying ? 0x7F : NumarkeredNS6.blinkState);
        const isIntroActivating = engine.getValue(group, "intro_start_activate") > 0;
        if (isIntroActivating) { NumarkeredNS6.sendLed(statusCC, 0x08, 0x7F); } else if (isPlaying) { NumarkeredNS6.sendLed(statusCC, 0x08, 0x00); } else {
            let atIntro = false;
            const introStartPos = engine.getValue(group, "intro_start_position");
            const trackSamples = engine.getValue(group, "track_samples");
            const playPos = engine.getValue(group, "playposition");
            if (trackSamples > 0 && introStartPos !== -1) { if (Math.abs((playPos * trackSamples) - introStartPos) < 5000) { atIntro = true; } }
            NumarkeredNS6.sendLed(statusCC, 0x08, atIntro ? 0x7F : 0x00);
        }
        return;
    }

    NumarkeredNS6.sendLed(statusCC, 0x09, isPlaying ? 0x7F : NumarkeredNS6.blinkState);
    if (isCueing) { NumarkeredNS6.sendLed(statusCC, 0x08, 0x7F); } else if (isPlaying) { NumarkeredNS6.sendLed(statusCC, 0x08, 0x00); } else {
        let atCue = false;
        const playPos = engine.getValue(group, "playposition");
        const cuePoint = engine.getValue(group, "cue_point");
        const trackSamples = engine.getValue(group, "track_samples");
        if (trackSamples > 0 && cuePoint !== -1) { if (Math.abs((playPos * trackSamples) - cuePoint) < 5000) { atCue = true; } } else if (playPos <= 0.005) { atCue = true; }
        NumarkeredNS6.sendLed(statusCC, 0x08, atCue ? 0x7F : NumarkeredNS6.blinkState);
    }
};

NumarkeredNS6.updateSyncLED = function(deckNum, midiChannel) {
    if (NumarkeredNS6.isBooting) { return; }
    const group = `[Channel${  deckNum  }]`;
    const deck = NumarkeredNS6.Decks[deckNum];
    if (!deck) { return; }

    if (deck.shiftButton && deck.shiftButton.state) {
        NumarkeredNS6.sendLed(0xB0 + midiChannel, 0x07, engine.getValue(group, "quantize") > 0 ? 0x7F : 0x00);
        return;
    }
    if (!engine.getValue(group, "sync_enabled")) { NumarkeredNS6.sendLed(0xB0 + midiChannel, 0x07, 0x00); return; }

    const isPlaying = engine.getValue(group, "play") > 0, beatActive = engine.getValue(group, "beat_active") > 0;
    NumarkeredNS6.sendLed(0xB0 + midiChannel, 0x07, isPlaying ? (beatActive ? 0x7F : 0x00) : 0x7F);
};

NumarkeredNS6.updateReverseLED = function(deckNum) {
    if (NumarkeredNS6.isBooting || !NumarkeredNS6.Decks[deckNum]) { return; }
    midi.sendShortMsg(0xB0 + NumarkeredNS6.Decks[deckNum].midiChannel, 0x16, engine.getValue(`[Channel${  deckNum  }]`, "reverse") ? 0x01 : 0x00);
};


// =======================================================
// 💿 PLATTER MOTOR AND STRIP SEARCH (LED ring rotation)
// =======================================================

NumarkeredNS6.updateJogRing = function(deckNum) {
    if (NumarkeredNS6.isBooting || !NumarkeredNS6.Decks[deckNum]) { return; }

    // 1. Get the deck this callback belongs to.
    const deck = NumarkeredNS6.Decks[deckNum];

    // 2. Read the values already cached in memory.
    const group = deck.group;
    const mChan = deck.midiChannel;

    const duration = engine.getValue(group, "duration");
    const playPos = engine.getValue(group, "playposition");

    if (duration <= 0 || engine.getValue(group, "track_loaded") === 0) {
        if (NumarkeredNS6.lastJogRingValue[deckNum] !== 0) {
            midi.sendShortMsg(0xB0 + mChan, 0x3A, 0x00);
            NumarkeredNS6.lastJogRingValue[deckNum] = 0;
        }
        return;
    }

    // 3. Use bitwise OR instead of Math.floor() to reduce CPU usage.
    const calc = (((playPos * duration) / 1.8) % 1 * 21) | 0;
    const ledIndex = Math.max(1, Math.min(21, calc + 1));

    // ⚡ Ask Mixxx directly whether the warning time has been reached.
    const isWarning = engine.getValue(group, "end_of_track") > 0;

    // At the end (isWarning), alternate between off and the LED at offset 0x40.
    const finalValue = isWarning ? (NumarkeredNS6.blinkState === 0 ? 0x00 : (ledIndex + 0x40)) : ledIndex;

    if (NumarkeredNS6.lastJogRingValue[deckNum] !== finalValue) {
        midi.sendShortMsg(0xB0 + mChan, 0x3A, finalValue);
        NumarkeredNS6.lastJogRingValue[deckNum] = finalValue;
    }
};

NumarkeredNS6.updateTouchStrip = function(value, group) {
    if (NumarkeredNS6.isBooting) { return; }
    const deckNum = script.deckFromGroup(group);
    if (!NumarkeredNS6.Decks[deckNum]) { return; }

    let ledValue = Math.min(15, Math.floor(value * 14) + 1);
    if (engine.getValue(group, "track_loaded") === 0) { ledValue = 0; }

    if (NumarkeredNS6.lastTouchStripValue[deckNum] === ledValue) { return; }
    NumarkeredNS6.lastTouchStripValue[deckNum] = ledValue;
    midi.sendShortMsg(0xB0 + NumarkeredNS6.Decks[deckNum].midiChannel, 0x4E, ledValue);
};


// =======================================================
// ⏱️ TIMER MANAGEMENT
// =======================================================

// =======================================================
// ⏱️ TIMER MANAGEMENT
// =======================================================

NumarkeredNS6.startTimers = function() {
    if (NumarkeredNS6.blinkTimer === 0) {
        NumarkeredNS6.blinkTimer = engine.beginTimer(500, function() {
            NumarkeredNS6.blinkState = (NumarkeredNS6.blinkState === 0) ? 0x7F : 0;

            for (let i = 1; i <= 4; i++) {
                if (NumarkeredNS6.Decks[i]) {
                    // 1. Update the hardware LEDs.
                    NumarkeredNS6.updatePlayCueLEDs(i, NumarkeredNS6.Decks[i].midiChannel);
                    NumarkeredNS6.updateSyncLED(i, NumarkeredNS6.Decks[i].midiChannel);

                }
            }
        });
    }

    if (NumarkeredNS6.displayTimer === 0) {
        NumarkeredNS6.displayTimer = engine.beginTimer(100, function() {
            for (let i = 1; i <= 4; i++) {
                if (NumarkeredNS6.Decks[i]) {
                    const group = `[Channel${  i  }]`;
                    NumarkeredNS6.updateTouchStrip(engine.getValue(group, "playposition"), group);
                }
            }
        });
    }
};


// =======================================================
// ⚙️ BASE MIDI COMPONENT CLASSES
// =======================================================

components.Encoder.prototype.input = function(_c, _ctrl, value) { this.inSetParameter(this.inGetParameter() + ((value === 0x01) ? NumarkeredNS6.encoderResolution : -NumarkeredNS6.encoderResolution)); };
components.Component.prototype.send = function(value) {
    if (this.midi === undefined || this.midi[0] === undefined || this.midi[1] === undefined) { return; }
    if (this.midi[2] === undefined) { this.midi[2] = this.midi[0]; }
    if (this.midi[3] === undefined) { this.midi[3] = this.midi[1]; }
    midi.sendShortMsg(this.midi[2], this.midi[3], value);
    if (this.sendShifted) {
        if (this.shiftChannel) { midi.sendShortMsg(this.midi[2] + this.shiftOffset, this.midi[3], value); } else if (this.shiftControl) { midi.sendShortMsg(this.midi[2], this.midi[3] + this.shiftOffset, value); }
    }
};

NumarkeredNS6.storedCrossfaderParams = {};
NumarkeredNS6.crossfaderCallbackConnections = [];
NumarkeredNS6.CrossfaderChangeCallback = function(value, group, control) { NumarkeredNS6.crossfaderChanged = true; NumarkeredNS6.storedCrossfaderParams[control] = value; };


// =======================================================
// 🚀 STANDARD INITIALIZATION (CLEAR ALL NOTES)
// =======================================================

NumarkeredNS6.init = function() {
    NumarkeredNS6.reconnectBurst.cancel();
    NumarkeredNS6.shuttingDown = false;
    NumarkeredNS6.isBooting = true; // Escudo Levantado!
    NumarkeredNS6.ledCache = {};
    NumarkeredNS6.lastBpmLed = -1;
    NumarkeredNS6.lastJogRingValue = [0, 0, 0, 0, 0];
    NumarkeredNS6.lastTouchStripValue = [null, 0, 0, 0, 0];

    midi.sendSysexMsg(NumarkeredNS6.SysExInit1, NumarkeredNS6.SysExInit1.length);
    midi.sendSysexMsg(NumarkeredNS6.SysExInit2, NumarkeredNS6.SysExInit2.length);

    // Ensure all layer states are cleared.
    midi.sendShortMsg(0x80, 0x31, 0x00);
    midi.sendShortMsg(0x80, 0x32, 0x00);
    midi.sendShortMsg(0x80, 0x33, 0x00);
    midi.sendShortMsg(0x80, 0x34, 0x00);

    NumarkeredNS6.Decks = [];
    for (let i = 1; i <= 4; i++) {
        // Start at the common ±8% range used by Serato DJ and many controllers.
        // The RANGE button cycles through ±8%, ±16%, and ±50%.
        engine.setValue(`[Channel${  i  }]`, "rateRange", NumarkeredNS6.rateRanges[0]);
        NumarkeredNS6.Decks[i] = new NumarkeredNS6.Deck(i);
        (function(dIdx) {
            const g = `[Channel${  dIdx  }]`;
            const mChan = NumarkeredNS6.Decks[dIdx].midiChannel;

            engine.makeConnection(g, "play", function() { NumarkeredNS6.updatePlayCueLEDs(dIdx, mChan); });
            engine.makeConnection(g, "playposition", function() { NumarkeredNS6.updateJogRing(dIdx); });
            engine.makeConnection(g, "sync_enabled", function() { NumarkeredNS6.updateSyncLED(dIdx, mChan); });
            engine.makeConnection(g, "quantize", function() { NumarkeredNS6.updateSyncLED(dIdx, mChan); });
            engine.makeConnection(g, "beat_active", function() { NumarkeredNS6.updateSyncLED(dIdx, mChan); });
            engine.makeConnection(g, "track_loaded", function(v) {
                NumarkeredNS6.updateJogRing(dIdx);
                if (v > 0) {
                    NumarkeredNS6.updatePlayCueLEDs(dIdx, mChan);
                    NumarkeredNS6.updateAutoLoopLEDs(dIdx);
                    NumarkeredNS6.updateBpmMeter();
                }
            });
            engine.makeConnection(g, "loop_enabled", function(v) {
                if (!NumarkeredNS6.isBooting) { midi.sendShortMsg(0xB0 + dIdx, 0x15, v ? 0x7F : 0x00); }
                NumarkeredNS6.updateAutoLoopLEDs(dIdx);
            });
            engine.makeConnection(g, "beatloop_size", function() {
                NumarkeredNS6.updateAutoLoopLEDs(dIdx);
            });
            engine.makeConnection(g, "pfl", function(value) {
                if (value > 0) { NumarkeredNS6.activePFLDeck = dIdx; } else if (NumarkeredNS6.activePFLDeck === dIdx) { NumarkeredNS6.activePFLDeck = 0; }
            });
        })(i);
    }

    // BPM Connections
    engine.makeConnection("[Channel1]", "bpm", NumarkeredNS6.updateBpmMeter);
    engine.makeConnection("[Channel2]", "bpm", NumarkeredNS6.updateBpmMeter);
    engine.makeConnection("[Channel3]", "bpm", NumarkeredNS6.updateBpmMeter);
    engine.makeConnection("[Channel4]", "bpm", NumarkeredNS6.updateBpmMeter);
    // The BPM meter's `bpm` value is already rate-adjusted. Listening to
    // `rate` simply refreshes the LED strip for every pitch-fader movement;
    // it must not be multiplied into BPM again.
    engine.makeConnection("[Channel1]", "rate", NumarkeredNS6.updateBpmMeter);
    engine.makeConnection("[Channel2]", "rate", NumarkeredNS6.updateBpmMeter);
    engine.makeConnection("[Channel3]", "rate", NumarkeredNS6.updateBpmMeter);
    engine.makeConnection("[Channel4]", "rate", NumarkeredNS6.updateBpmMeter);

    // Crossfader Connections
    Object.keys(NumarkeredNS6.scratchXFader).forEach(function(control) {
        const connectionObject = engine.makeConnection("[Mixer Profile]", control, NumarkeredNS6.CrossfaderChangeCallback.bind(this));
        if (connectionObject) {
            connectionObject.trigger();
            NumarkeredNS6.crossfaderCallbackConnections.push(connectionObject);
        }
    }.bind(this));

    NumarkeredNS6.FX.RoutingTable.forEach(function(cfg) {
        engine.setValue(`[EffectRack1_EffectUnit${  cfg.unit  }]`, `group_${  cfg.target  }_enable`, 0);
    });

    NumarkeredNS6.Mixer = new NumarkeredNS6.MixerTemplate();
    NumarkeredNS6.connectDeckLayers();
    NumarkeredNS6.FX.init();
    NumarkeredNS6.FX.initRouting();

    NumarkeredNS6.bootAnimation();

    print(`Numark NS6: layers initialized. Left deck ${  NumarkeredNS6.leftDeck  } | Right deck ${  NumarkeredNS6.rightDeck}`);
};



// =======================================================
// 🎇 VEGAS MODE: PROTECTED ANIMATION WITH ACTIVE SUPPRESSION
// =======================================================

// =======================================================
// 🎇 VEGAS MODE: PROTECTED ANIMATION WITH ACTIVE SUPPRESSION
// =======================================================

NumarkeredNS6.bootAnimation = function() {
    let step = 0;

    NumarkeredNS6.animTimer = engine.beginTimer(50, function() {
        step++;

        // 🛡️ ACTIVE SUPPRESSION
        midi.sendShortMsg(0x80, 0x31, 0x00); midi.sendShortMsg(0x80, 0x32, 0x00);
        midi.sendShortMsg(0x80, 0x33, 0x00); midi.sendShortMsg(0x80, 0x34, 0x00);
        for (let d = 1; d <= 4; d++) { midi.sendShortMsg(0xB0 + d, 0x18, 0x00); }

        if (step > 30) {
            engine.stopTimer(NumarkeredNS6.animTimer);
            NumarkeredNS6.animTimer = 0;
            return;
        }
        for (let i = 1; i <= 4; i++) {
            const deck = NumarkeredNS6.Decks[i];
            if (!deck) { continue; }
            const cc = 0xB0 + deck.midiChannel;
            const stripVal = (step <= 15) ? step : (30 - step);
            if (stripVal >= 1 && stripVal <= 15) { midi.sendShortMsg(cc, 0x4E, stripVal); }
            midi.sendShortMsg(cc, 0x3A, Math.min(21, step));
            if (step % 3 === 0) {
                const cueIndex = Math.floor(step / 3);
                if (cueIndex >= 1 && cueIndex <= 5) { midi.sendShortMsg(cc, 0x0A + cueIndex, 0x7F); }
            }
        }
    });

    NumarkeredNS6.parachuteTimer = engine.beginTimer(1600, function() {
        NumarkeredNS6.isBooting = false;
        NumarkeredNS6.parachuteTimer = 0;

        for (let d = 1; d <= 4; d++) {
            if (!NumarkeredNS6.Decks[d]) { continue; }
            const mChan = NumarkeredNS6.Decks[d].midiChannel;
            midi.sendShortMsg(0xB0 + mChan, 0x4E, 0x00);
            midi.sendShortMsg(0xB0 + mChan, 0x3A, 0x00);
            for (let h = 1; h <= 5; h++) { midi.sendShortMsg(0xB0 + mChan, 0x0A + h, 0x00); }

            for (let hc = 1; hc <= 5; hc++) {
                if (engine.getValue(`[Channel${  d  }]`, `hotcue_${  hc  }_position`) !== -1) {
                    midi.sendShortMsg(0xB0 + mChan, 0x0A + hc, 0x7F);
                }
            }
            NumarkeredNS6.updatePlayCueLEDs(d, mChan);
            NumarkeredNS6.updateSyncLED(d, mChan);
            NumarkeredNS6.updateJogRing(d);
            NumarkeredNS6.Decks[d].pitchLedHandler.trigger();
        }
        NumarkeredNS6.updateBpmMeter();

        // 🎯 INITIAL WAKE-UP (configured for four decks)
        var wakeTimerId = engine.beginTimer(300, function() {
            if (NumarkeredNS6.startupWakeTimer !== wakeTimerId || NumarkeredNS6.shuttingDown) { return; }
            NumarkeredNS6.startupWakeTimer = 0;

            for (let dIdx = 1; dIdx <= 4; dIdx++) {
                if (!NumarkeredNS6.Decks[dIdx]) { continue; }
                const mc = NumarkeredNS6.Decks[dIdx].midiChannel;
                midi.sendShortMsg(0xB0 + mc, 0x3B, 0x01); // Touch sensor ON
                midi.sendShortMsg(0xB0 + dIdx, 0x18, NumarkeredNS6.deckLoopMode[dIdx] ? 0x01 : 0x02);
                NumarkeredNS6.updateAutoLoopLEDs(dIdx); // Força os LEDs de 1, 2, 4, 8 a acenderem!
                midi.sendShortMsg(0xB0 + mc, 0x12, 0x7F); // Scratch LED ON
                NumarkeredNS6.Decks[dIdx].scratchMode = true;
            }

            NumarkeredNS6.syncLayerLEDs();
            NumarkeredNS6.startTimers();
            print("Numark NS6: startup complete; layer state synchronized.");
        }, true);
        NumarkeredNS6.startupWakeTimer = wakeTimerId;

    }, true);
};

// =======================================================
// 🎚️ MIXER AND GENERAL CONTAINER STRUCTURE
// =======================================================

// Global state used by the BPM meter to identify the visible decks.
NumarkeredNS6.leftDeck = 1;
NumarkeredNS6.rightDeck = 2;
NumarkeredNS6.navTarget = 3;

// Browse and sidebar controls are defined by the Numarkered skin.
NumarkeredNS6.libraryNavigationRequest = 0;
NumarkeredNS6.libraryFocusPending = false;
NumarkeredNS6.queueLibraryFocus = function(widget) {
    const request = ++NumarkeredNS6.libraryNavigationRequest;
    NumarkeredNS6.libraryFocusPending = true;
    NumarkeredNS6.navTarget = widget;
    // The page switch and focus request are processed by the GUI thread.
    const finish = function() {
        NumarkeredNS6.libraryFocusPending = false;
        NumarkeredNS6.updateNavLEDs();
    };
    const requestFocus = function(attempt) {
        if (request !== NumarkeredNS6.libraryNavigationRequest) { return; }
        if (engine.getValue("[Tab]", "library") <= 0) { finish(); return; }
        const sidebarVisible = engine.getValue("[Skin]", "show_library_sidebar") > 0;
        const target = widget === 2 && !sidebarVisible ? 3 : widget;
        NumarkeredNS6.focusLibraryWidget(target);
        NumarkeredNS6.beginOneShot(75, function() {
            if (request !== NumarkeredNS6.libraryNavigationRequest) { return; }
            if (engine.getValue("[Tab]", "library") <= 0) { finish(); return; }
            const actual = engine.getValue("[Library]", "focused_widget");
            if (actual === target) { finish(); return; }
            if (attempt < 2) { requestFocus(attempt + 1); return; }
            print("Numarkered: focus request " + target + " not confirmed; actual " + actual);
            finish();
        });
    };
    NumarkeredNS6.beginOneShot(75, function() { requestFocus(1); });
};
NumarkeredNS6.toggleBrowser = function() {
    if (engine.getValue("[Tab]", "library") > 0) {
        ++NumarkeredNS6.libraryNavigationRequest;
        NumarkeredNS6.libraryFocusPending = false;
        engine.setValue("[Tab]", "overview", 1);
    } else {
        engine.setValue("[Tab]", "library", 1);
        NumarkeredNS6.queueLibraryFocus(3);
    }
    NumarkeredNS6.updateNavLEDs();
};
NumarkeredNS6.toggleSidebar = function() {
    const browsing = engine.getValue("[Tab]", "library") > 0;
    const visible = engine.getValue("[Skin]", "show_library_sidebar") > 0;
    const show = browsing ? !visible : true;
    engine.setValue("[Skin]", "show_library_sidebar", show ? 1 : 0);
    if (!browsing) { engine.setValue("[Tab]", "library", 1); }
    NumarkeredNS6.queueLibraryFocus(show ? 2 : 3);
    NumarkeredNS6.updateNavLEDs();
};
NumarkeredNS6.alternateLibraryFocus = function() {
    const browsing = engine.getValue("[Tab]", "library") > 0;
    const sidebarVisible = engine.getValue("[Skin]", "show_library_sidebar") > 0;
    const focused = engine.getValue("[Library]", "focused_widget");
    if (browsing && !NumarkeredNS6.libraryFocusPending && (focused === 2 || focused === 3)) {
        NumarkeredNS6.navTarget = focused;
    }
    if (!browsing) { engine.setValue("[Tab]", "library", 1); }
    const next = sidebarVisible && (!browsing || NumarkeredNS6.navTarget === 3) ? 2 : 3;
    NumarkeredNS6.queueLibraryFocus(next);
};
NumarkeredNS6.focusLibraryWidget = function(widget) {
    if (widget === 2 || widget === 3) { NumarkeredNS6.navTarget = widget; }
    engine.setValue("[Library]", "focused_widget", widget);
};
NumarkeredNS6.navigateLibrary = function(direction) {
    const focusedWidget = engine.getValue("[Library]", "focused_widget");
    if (NumarkeredNS6.libraryFocusPending) { return; }
    if (focusedWidget === 2 || focusedWidget === 3) { NumarkeredNS6.navTarget = focusedWidget; }
    if (focusedWidget === 0) { NumarkeredNS6.focusLibraryWidget(NumarkeredNS6.navTarget); }
    engine.setValue("[Library]", "MoveVertical", direction);
};
NumarkeredNS6.updateNavLEDs = function() {
    const focusedWidget = engine.getValue("[Library]", "focused_widget");
    if (!NumarkeredNS6.libraryFocusPending && (focusedWidget === 2 || focusedWidget === 3)) {
        NumarkeredNS6.navTarget = focusedWidget;
    }
    const browsing = engine.getValue("[Tab]", "library") > 0;
    const sidebarVisible = engine.getValue("[Skin]", "show_library_sidebar") > 0;
    NumarkeredNS6.sendLed(0xB0, 0x01, 0x7F); // VIEW
    NumarkeredNS6.sendLed(0xB0, 0x03, browsing && sidebarVisible ? 0x7F : 0x00); // CRATES
    NumarkeredNS6.sendLed(0xB0, 0x04, 0x00); // PREPARE is unused
    NumarkeredNS6.sendLed(0xB0, 0x05, browsing ? 0x7F : 0x00); // FILES
};
NumarkeredNS6.toggleDeckLayout = function() {
    const nextState = engine.getValue("[Skin]", "show_4decks") > 0 ? 0 : 1;
    engine.setValue("[Skin]", "show_4decks", nextState);
    return nextState;
};
// The layer switches are physical two-state controls.  Do not echo their
// incoming CC value through components.Button: doing so feeds the NS6's own
// switch state back into the controller and can leave its LED blinking or
// latched.  Drive each LED from the selected deck instead.
// The skin owns the visible layer. Keep controller state and skin clicks in sync.
NumarkeredNS6.deckLayerConnections = [];
NumarkeredNS6.connectDeckLayers = function() {
    ["left", "right"].forEach(function(side) {
        const connection = engine.makeConnection("[Skin]", "layer_" + side, function(value) {
            const deck = side === "left" ? (value > 0 ? 3 : 1) : (value > 0 ? 4 : 2);
            if (side === "left") { NumarkeredNS6.leftDeck = deck; }
            else { NumarkeredNS6.rightDeck = deck; }
            NumarkeredNS6.syncLayerLEDs();
            NumarkeredNS6.refreshDeckLeds(deck);
            NumarkeredNS6.updateBpmMeter();
        });
        if (connection) {
            NumarkeredNS6.deckLayerConnections.push(connection);
            connection.trigger();
        }
    });
};

NumarkeredNS6.syncLayerLEDs = function() {
    midi.sendShortMsg(0xB0, 0x50, NumarkeredNS6.leftDeck === 3 ? 0x7F : 0x00);
    midi.sendShortMsg(0xB0, 0x51, NumarkeredNS6.rightDeck === 4 ? 0x7F : 0x00);
};

NumarkeredNS6.MixerTemplate = function() {

    // Original NS6 Split Cue switch: Note On/Off, channel 1, note 0.
    // Mirror its reported state; Note On enables Split Cue and Note Off disables it.
    this.splitCueSwitch = new components.Button({
        midi: [0x90, 0x00], group: "[Master]",
        outConnect: false,
        input: function(_ch, _ctrl, value) {
            engine.setValue("[Master]", "headSplit", value > 0 ? 1 : 0);
        },
        shutdown: function() {}
    });

    // The NS6 sends the physical switch position as a CC value.
    this.deckChangeR = new components.Button({
        midi: [0xB0, 0x51],
        outConnect: false,
        input: function(_c, _ctrl, value) {
            engine.setValue("[Skin]", "layer_right", value > 0 ? 1 : 0);
        }
    });
    this.deckChangeL = new components.Button({
        midi: [0xB0, 0x50],
        outConnect: false,
        input: function(_c, _ctrl, value) {
            engine.setValue("[Skin]", "layer_left", value > 0 ? 1 : 0);
        }
    });

    this.channelInputSwitcher1 = new components.Button({midi: [0x90, 0x47], group: "[Channel1]", inKey: "mute", type: components.Button.prototype.types.powerWindow});
    this.channelInputSwitcher2 = new components.Button({midi: [0x90, 0x48], group: "[Channel2]", inKey: "mute", type: components.Button.prototype.types.powerWindow});
    this.channelInputSwitcher3 = new components.Button({midi: [0x90, 0x49], group: "[Channel3]", inKey: "mute", type: components.Button.prototype.types.powerWindow});
    this.channelInputSwitcher4 = new components.Button({midi: [0x90, 0x4A], group: "[Channel4]", inKey: "mute", type: components.Button.prototype.types.powerWindow});

    this.changeCrossfaderContour = new components.Button({
        midi: [0x90, 0x4B], state: false,
        input: function(channel, control, value, status) {
            NumarkeredNS6.crossfaderCallbackConnections.forEach(function(cb) { cb.disconnect(); });
            NumarkeredNS6.crossfaderCallbackConnections = [];
            this.state=this.isPress(channel, control, value, status);
            const targetParams = this.state ? NumarkeredNS6.scratchXFader : NumarkeredNS6.storedCrossfaderParams;

            Object.keys(targetParams).forEach(function(ctrl) {
                const val = targetParams[ctrl];
                engine.setValue("[Mixer Profile]", ctrl, val);
                NumarkeredNS6.crossfaderCallbackConnections.push(engine.makeConnection("[Mixer Profile]", ctrl, NumarkeredNS6.CrossfaderChangeCallback.bind(this)));
            }.bind(this));
        }
    });

    this.navigationEncoderTick = new components.Encoder({
        midi: [0xB0, 0x44], group: "[Library]",
        input: function(ch, ctrl, val) {
            if (val === 0 || val === 64) { return; }
            const shifted = [1, 2, 3, 4].some(function(i) {
                const deck = NumarkeredNS6.Decks[i];
                return deck && deck.shiftButton && deck.shiftButton.state;
            });
            if (!shifted) {
                NumarkeredNS6.navigateLibrary(val < 64 ? 1 : -1);
                return;
            }
            // Step Mixxx's numeric zoom value directly for each encoder detent.
            const zoomDelta = val < 64 ? 1 : -1;
            for (let i = 1; i <= 4; i++) {
                const group = "[Channel" + i + "]";
                const zoom = engine.getValue(group, "waveform_zoom");
                engine.setValue(group, "waveform_zoom", Math.max(1, Math.min(10, zoom + zoomDelta)));
            }
        }
    });
    this.autoDjAddButton = new components.Button({midi: [0x90, 0x0D], group: "[AutoDJ]", input: function(ch, ctrl, val) { if (val === 0) { return; } engine.setValue("[Library]", "AutoDjAddBottom", 1); }});

    // this.backButton = new components.Button({ midi: [0x90, 0x06], group: "[Library]", input: function (ch, ctrl, value) { if (value > 0) engine.setValue("[Library]", "MoveFocus", -1); } });
    // this.fwdButton = new components.Button({ midi: [0x90, 0x07], group: "[Library]", input: function (ch, ctrl, value) { if (value > 0) engine.setValue("[Library]", "MoveFocus", 1); } });

    // --- 🗺️ ADVANCED SKIN NAVIGATION (Engine DJ) ---

    // =======================================================
    // 🗺️ UNIVERSAL HYBRID NAVIGATION (CUSTOM + DEFAULT SKINS)
    // =======================================================
    // VIEW button (0x01) - Toggle between 2-deck and 4-deck layouts.
    this.viewButton = new components.Button({
        midi: [0x90, 0x01],
        input: function(ch, ctrl, val) {
            if (val > 0) {
                NumarkeredNS6.toggleDeckLayout();
            }
        }
    });

    // FILES toggles Browse and focuses the track table when opened.
    this.filesButton = new components.Button({
        midi: [0x90, 0x0A],
        input: function(ch, ctrl, val) {
            if (val > 0) {
                NumarkeredNS6.toggleBrowser();
            }
        }
    });

    // CRATES toggles the Browse sidebar and focuses the visible pane.
    this.cratesButton = new components.Button({
        midi: [0x90, 0x0B],
        input: function(ch, ctrl, val) {
            if (val > 0) {
                NumarkeredNS6.toggleSidebar();
            }
        }
    });

    // PREPARE is intentionally unused.
    this.prepareButton = new components.Button({
        midi: [0x90, 0x09],
        input: function() {}
    });

    // =======================================================
    // 🚥 NAVIGATION LED ENGINE
    // =======================================================
    if (NumarkeredNS6.navTimer === 0) { NumarkeredNS6.navTimer = engine.beginTimer(250, NumarkeredNS6.updateNavLEDs); }





    // BACK and FWD alternate between the two visible library panes.
    this.backButton = new components.Button({
        midi: [0x90, 0x06], group: "[Library]",
        input: function(ch, ctrl, value) {
            if (value > 0) {
                NumarkeredNS6.alternateLibraryFocus();
            }
        }
    });

    // FWD uses the same two-pane cycle as BACK.
    this.fwdButton = new components.Button({
        midi: [0x90, 0x07], group: "[Library]",
        input: function(ch, ctrl, value) {
            if (value > 0) {
                NumarkeredNS6.alternateLibraryFocus();
            }
        }
    });

    // Encoder button (push): open/close folders.
    this.navigationEncoderButton = new components.Button({
        midi: [0x90, 0x08], group: "[Library]",
        input: function(ch, ctrl, val) {
            if (val === 0) { return; } // Só processa ao apertar

            // 1. Check whether SHIFT is pressed for the secondary function.
            let isShifted = false;
            for (let i = 1; i <= 4; i++) {
                if (NumarkeredNS6.Decks[i] && NumarkeredNS6.Decks[i].shiftButton && NumarkeredNS6.Decks[i].shiftButton.state) {
                    isShifted = true; break;
                }
            }

            if (isShifted) {
                // SHIFT + CLICK: Toggle AutoDJ.
                engine.setValue("[AutoDJ]", "enabled", !engine.getValue("[AutoDJ]", "enabled"));
                // Give immediate visual feedback with the button LED.
                midi.sendShortMsg(0xB0, 0x08, 0x7F);
                NumarkeredNS6.beginOneShot(100, function() { midi.sendShortMsg(0xB0, 0x08, 0x00); });
            } else {
                // 🎯 Toggle the selected folder in the sidebar tree.
                // This expands or collapses the selected item in the sidebar tree.
                NumarkeredNS6.focusLibraryWidget(NumarkeredNS6.navTarget);
                engine.setValue("[Library]", "GoToItem", 1);
            }
        }
    });

};
NumarkeredNS6.MixerTemplate.prototype = new components.ComponentContainer();

// =======================================================
// 🔥 HOTCUE MANAGEMENT
// =======================================================

NumarkeredNS6.HotcuesContainer = function(channel) {
    components.ComponentContainer.call(this); // Garante a herança para o Shift funcionar
    this.group = `[Channel${  channel  }]`;
    const theContainer = this;

    for (let i = 1; i <= 5; i++) {
        this[`hotCue${  i}`] = new components.Button({
            midi: [0x90 + channel, 0x12 + i, 0xB0 + channel, 0x0A + i],
            number: i,
            group: theContainer.group,

            // 1. The native "push" component passes press (1) and release (0) to Mixxx.
            type: components.Button.prototype.types.push,

            // 2. Initial state: treat this as a play/preview trigger.
            inKey: `hotcue_${  i  }_activate`,

            // 3. Hold SHIFT to switch to clear and change the color to red.
            shift: function() {
                this.inKey = `hotcue_${  this.number  }_clear`;
                if (engine.getValue(this.group, `hotcue_${  this.number  }_position`) !== -1 && !NumarkeredNS6.isBooting) {
                    midi.sendShortMsg(this.midi[2], this.midi[3], 0x01);
                }
            },

            // 4. Release SHIFT to restore the normal function and white color.
            unshift: function() {
                this.inKey = `hotcue_${  this.number  }_activate`;
                if (engine.getValue(this.group, `hotcue_${  this.number  }_position`) !== -1 && !NumarkeredNS6.isBooting) {
                    midi.sendShortMsg(this.midi[2], this.midi[3], 0x7F);
                }
            }
        });

        // 5. Monitor whether the cue was created or deleted with the mouse/PC.
        (function(btn, grp, num) {
            engine.makeConnection(grp, `hotcue_${  num  }_position`, function(value) {
                if (NumarkeredNS6.isBooting) { return; } // Blinda a animação Vegas Mode

                if (value === -1) {
                    midi.sendShortMsg(btn.midi[2], btn.midi[3], 0x00); // Apagado
                } else {
                    // If the cue exists, check SHIFT to choose the LED color.
                    const deckNum = script.deckFromGroup(grp);
                    const isShifted = NumarkeredNS6.Decks[deckNum].shiftButton.state;
                    midi.sendShortMsg(btn.midi[2], btn.midi[3], isShifted ? 0x01 : 0x7F);
                }
            });
        })(this[`hotCue${  i}`], theContainer.group, i);
    }
};
NumarkeredNS6.HotcuesContainer.prototype = new components.ComponentContainer();


// ==========================================================
// 🚀 SMART FADER START
// ==========================================================

NumarkeredNS6.faderStartLeft = false; NumarkeredNS6.faderStartRight = false; NumarkeredNS6.prevCrossfader = 0;
NumarkeredNS6.toggleFaderStartLeft = function(ch, ctrl, val) { if (val > 0) { NumarkeredNS6.faderStartLeft = !NumarkeredNS6.faderStartLeft; midi.sendShortMsg(0x90, 0x02, NumarkeredNS6.faderStartLeft ? 0x7F : 0x00); } };
NumarkeredNS6.toggleFaderStartRight = function(ch, ctrl, val) { if (val > 0) { NumarkeredNS6.faderStartRight = !NumarkeredNS6.faderStartRight; midi.sendShortMsg(0x90, 0x03, NumarkeredNS6.faderStartRight ? 0x7F : 0x00); } };
NumarkeredNS6.setFaderStartPlayback = function(deckNum, playing) {
    const group = `[Channel${  deckNum  }]`;
    const deck = NumarkeredNS6.Decks[deckNum];
    if (playing) {
        if (deck) { deck.transportWantsPlay = true; }
        engine.setValue(group, "play", 1);
    } else {
        NumarkeredNS6.resetTransportIntentForCue(deck);
        engine.setValue(group, "cue_gotoandstop", 1);
        engine.setValue(group, "cue_gotoandstop", 0);
    }
};

engine.makeConnection("[Master]", "crossfader", function(value) {
    if (NumarkeredNS6.faderStartLeft && value > -0.95 && NumarkeredNS6.prevCrossfader <= -0.95) { for (let i = 1; i <= 4; i++) { if (engine.getValue(`[Channel${  i  }]`, "orientation") === 0) { NumarkeredNS6.setFaderStartPlayback(i, true); } } } else if (NumarkeredNS6.faderStartLeft && value <= -0.95 && NumarkeredNS6.prevCrossfader > -0.95) { for (let i = 1; i <= 4; i++) { if (engine.getValue(`[Channel${  i  }]`, "orientation") === 0) { NumarkeredNS6.setFaderStartPlayback(i, false); } } }

    if (NumarkeredNS6.faderStartRight && value < 0.95 && NumarkeredNS6.prevCrossfader >= 0.95) { for (let i = 1; i <= 4; i++) { if (engine.getValue(`[Channel${  i  }]`, "orientation") === 2) { NumarkeredNS6.setFaderStartPlayback(i, true); } } } else if (NumarkeredNS6.faderStartRight && value >= 0.95 && NumarkeredNS6.prevCrossfader < 0.95) { for (let i = 1; i <= 4; i++) { if (engine.getValue(`[Channel${  i  }]`, "orientation") === 2) { NumarkeredNS6.setFaderStartPlayback(i, false); } } }
    NumarkeredNS6.prevCrossfader = value;
});


// =======================================================
// 🎧 INDIVIDUAL DECK STRUCTURE
// =======================================================

NumarkeredNS6.Deck = function(channel) {
    components.Deck.call(this, channel);
    const groupName = `[Channel${  channel  }]`;
    this.deckNum = channel; this.midiChannel = channel; this.group = groupName; this.rateRangeEntry = 0;
    const theDeck = this;
    this.hotcuesContainer = new NumarkeredNS6.HotcuesContainer(channel);
    this.gridSlipMode = false; this.gridAdjustMode = false; this.skipMode = false; this.scratchMode = true; this.isSearching = false;
    this.cuePressed = false;
    this.cuePressAction = null;
    this.cueGuardTimer = 0;
    this.cueIntentSyncTimer = 0;
    this.playPressed = false;
    this.lastPlayPressAt = 0;

    this.eqKnobs = [];
    for (let i = 1; i <= 3; i++) {
        this.eqKnobs[i] = NumarkeredNS6.filteredPot14Bit({
            midi: [0xB0, 0x29 + i + 5 * (channel - 1)], group: `[EqualizerRack1_${  theDeck.group  }_Effect1]`, inKey: `parameter${  i}`,
            inValueScale: function(v) { return (v > this.max * 0.46997 && v < this.max * 0.50659) ? (v + this.max * 0.015625) / this.max : v / this.max; }
        });
    }
    this.gainKnob = NumarkeredNS6.filteredPot14Bit({
        midi: [0xB0, 0x2C + 5 * (channel - 1)], group: groupName, inKey: "pregain",
        shift: function() { this.group = `[QuickEffectRack1_${  theDeck.group  }]`; this.inKey = "super1"; }, unshift: function() { this.group = theDeck.group; this.inKey = "pregain"; }
    });


    this.playButton = new components.Button({
        midi: [0x90 + channel, 0x11, 0xB0 + channel, 0x09],
        group: groupName,
        output: function() {},
        input: function(ch, ctrl, val, st, grp) {
            print(`NS6 MIDI button PLAY deck=${  theDeck.deckNum  } edge=${  ((st & 0xF0) === 0x80 || val === 0) ? "up" : "down"  } raw=${  st  }/${  ctrl  }/${  val}`);
            // Treat Note Off by status, because some NS6 releases carry 0x7D
            // instead of zero as release velocity. Otherwise the press latch
            // stays set and every later press is incorrectly discarded.
            if ((st & 0xF0) === 0x80 || val === 0) {
                theDeck.playPressed = false;
                return;
            }
            if (val > 0) {
                if (!NumarkeredNS6.acceptPlayPress(theDeck, Date.now())) {
                    return;
                }
                // 🎯 If the platter just moved, cancel the timer and scratch now.
                // 🎯 If the platter just moved, cancel the timer and scratch now.
                // var deck = NumarkeredNS6.Decks[theDeck.deckNum];
                const deckNum = script.deckFromGroup(grp);
                const deck = NumarkeredNS6.Decks[deckNum];

                NumarkeredNS6.forceJogRelease(deckNum, deck, grp, "play press");

                NumarkeredNS6.toggleDeckPlay(deckNum, grp);
            }
        }
    });
    // Use Mixxx's native CUE control directly. A pending scratch handoff may
    // otherwise restore play shortly after CUE has stopped the deck, so CUE
    // always cancels that pending recovery before it reaches Mixxx.
    this.cueButton = new components.Button({
        midi: [0x90 + channel, 0x10, 0xB0 + channel, 0x08],
        group: groupName,
        output: function() {},
        input: function(ch, ctrl, val, st, grp) {
            const deck = NumarkeredNS6.Decks[theDeck.deckNum];
            const pressed = val > 0;
            print(`NS6 MIDI button CUE deck=${  theDeck.deckNum  } edge=${  pressed ? "down" : "up"  } raw=${  st  }/${  ctrl  }/${  val}`);

            if (pressed) {
                // A second press without an intervening release is not a
                // valid NS6 button sequence. Repair the missing Note Off and
                // discard this edge; immediately re-pressing cue_default can
                // set a new cue during Mixxx's asynchronous return-to-cue seek.
                if (deck.cuePressed) {
                    print(`NS6 cue repaired missing release deck=${  theDeck.deckNum}`);
                    deck.releaseCue(grp, "repaired");
                    return;
                }
                deck.cuePressed = true;
                deck.cuePressAction = deck.cueGuardTimer !== 0 ? "return" : "default";
                // CUE returns/stops the deck. Clear the cached Play intent now
                // so the very next PLAY press starts instead of acting as pause.
                NumarkeredNS6.resetTransportIntentForCue(deck);
                if (deck.scrubTimer !== undefined && deck.scrubTimer !== 0) {
                    engine.stopTimer(deck.scrubTimer);
                    deck.scrubTimer = 0;
                }
                if (deck.scratchReleaseTimer !== undefined && deck.scratchReleaseTimer !== 0) {
                    engine.stopTimer(deck.scratchReleaseTimer);
                    deck.scratchReleaseTimer = 0;
                }
                if (deck.playbackGuardTimer !== undefined && deck.playbackGuardTimer !== 0) {
                    engine.stopTimer(deck.playbackGuardTimer);
                    deck.playbackGuardTimer = 0;
                }
                if (engine.isScratching(theDeck.deckNum)) {
                    engine.scratchDisable(theDeck.deckNum);
                }
                deck.isAutoScrubbing = false;
                deck.wasPlayingBeforeScratch = false;
                print(`NS6 cue press deck=${  theDeck.deckNum  } play=${  engine.getValue(grp, "play")}`);
                if (deck.cuePressAction === "return") {
                    // During the short seek-settling window, preview the
                    // saved cue while held. This avoids redefining it at a
                    // transient playhead position and preserves press/hold.
                    engine.setValue(grp, "cue_preview", 1);
                    return;
                }
                engine.setValue(grp, "cue_default", 1);
            } else {
                if (!deck.cuePressed) { return; }
                if (deck.cuePressAction === "return") {
                    engine.setValue(grp, "cue_preview", 0);
                    deck.cuePressed = false;
                    deck.cuePressAction = null;
                    NumarkeredNS6.syncTransportIntentAfterCue(deck, grp);
                    return;
                }
                engine.setValue(grp, "cue_default", 0);
                deck.releaseCue(grp, "raw");
            }
        }
    });

    // Some NS6 units intermittently report a CUE Note Off with the correct
    // channel status but the filler bytes 0x7D 0x7D instead of note 0x10,
    // velocity 0. The XML routes that signature here. Treat it as a release
    // only while this deck's CUE is genuinely held, so it cannot affect any
    // unrelated malformed MIDI report.
    this.releaseCue = function(grp, source) {
        if (!theDeck.cuePressed) { return; }
        theDeck.cuePressed = false;
        if (theDeck.cuePressAction === "default") {
            engine.setValue(grp, "cue_default", 0);
        } else if (theDeck.cuePressAction === "return") {
            engine.setValue(grp, "cue_preview", 0);
        }
        const shouldGuardRepeat = theDeck.cuePressAction === "default";
        theDeck.cuePressAction = null;
        if (shouldGuardRepeat) {
            if (theDeck.cueGuardTimer !== 0) { engine.stopTimer(theDeck.cueGuardTimer); }
            theDeck.cueGuardTimer = engine.beginTimer(180, function() {
                theDeck.cueGuardTimer = 0;
            }, true);
        }
        print(`NS6 cue ${  source  }-release deck=${  theDeck.deckNum  } play=${  engine.getValue(grp, "play")}`);
        NumarkeredNS6.syncTransportIntentAfterCue(theDeck, grp);
    };
    // One XML binding handles this shared malformed Note Off for PLAY, CUE,
    // and jog touch; each repair only acts when its own state is latched.
    this.transportMalformedRelease = function(ch, ctrl, val, st, grp) {
        NumarkeredNS6.repairMalformedTransportRelease(theDeck, grp, ctrl, val);
    };

    this.shiftButton = new components.Button({
        midi: [0x90 + channel, 0x12, 0xB0 + channel, 0x0A], type: components.Button.prototype.types.powerWindow, state: false,
        inToggle: function() {
            this.state = !this.state;

            if (this.state) {
                // "theDeck" propagates the command to everything in the deck, including hotcues.
                theDeck.shift();
                NumarkeredNS6.Mixer.shift();
            } else {
                // "theDeck" reverses the command for everything in the deck.
                theDeck.unshift();
                NumarkeredNS6.Mixer.unshift();
            }

            this.output(this.state);
            try { NumarkeredNS6.updatePlayCueLEDs(theDeck.deckNum, theDeck.midiChannel); NumarkeredNS6.updateSyncLED(theDeck.deckNum, theDeck.midiChannel); NumarkeredNS6.FX.updateLEDs(); } catch (error) { if (NumarkeredNS6.debug) { print(`NS6 shift LED refresh failed: ${error}`); } }
        }
    });

    this.syncButton = new components.Button({
        midi: [0x90 + channel, 0x0F], group: groupName,
        input: function(ch, ctrl, val, st, grp) {
            if (val === 0) { return; }
            const deck = NumarkeredNS6.Decks[theDeck.deckNum];
            if (deck.shiftButton && deck.shiftButton.state) { engine.setValue(grp, "quantize", !engine.getValue(grp, "quantize")); } else { engine.setValue(grp, "sync_enabled", !engine.getValue(grp, "sync_enabled")); }
            NumarkeredNS6.updateSyncLED(theDeck.deckNum, theDeck.midiChannel);
        }
    });

    this.gridSetClearInput = function(ch, ctrl, val, st, grp) { if (val > 0 && !theDeck.shiftButton.state) { const action = "beats_translate_curpos"; engine.setValue(grp, action, 1); const release = function() { engine.setValue(grp, action, 0); }; NumarkeredNS6.beginOneShot(100, release, release); } };
    this.gridSlipAdjustInput = function(ch, ctrl, val) { if (val > 0) { theDeck.gridAdjustMode = theDeck.shiftButton.state; theDeck.gridSlipMode = !theDeck.shiftButton.state; } else { theDeck.gridSlipMode = false; theDeck.gridAdjustMode = false; } };
    this.skipButtonInput = function(ch, ctrl, val) { theDeck.skipMode = (val > 0); if (val === 0) { theDeck.skipAccumulator = 0; } };

    this.crossfaderAssignLeft = new components.Button({midi: [0x90, 0x33 + (this.deckNum * 2)], group: groupName, input: function(ch, ctrl, val, st, grp) { if (val > 0) { engine.setValue(grp, "orientation", 0); } else if (engine.getValue(grp, "orientation") === 0) { engine.setValue(grp, "orientation", 1); } }});
    this.crossfaderAssignRight = new components.Button({midi: [0x90, 0x34 + (this.deckNum * 2)], group: groupName, input: function(ch, ctrl, val, st, grp) { if (val > 0) { engine.setValue(grp, "orientation", 2); } else if (engine.getValue(grp, "orientation") === 2) { engine.setValue(grp, "orientation", 1); } }});

    this.pflButton = new components.Button({
        midi: [0x90, 0x30+channel], group: NumarkeredNS6.pflGroupForChannel(channel), key: "pfl",
        // PFL LEDs are controlled internally by the NS6 mixer. Do not emit
        // MIDI feedback on state changes or during controller shutdown.
        outConnect: false,
        shutdown: function() {},
        input: function(_c, _ctrl, val, status) {
            NumarkeredNS6.pflButtonInput(channel, val, status);
        }
    });

    const loadNote = (channel === 1 || channel === 3) ? 0x0C : 0x0E;
    this.loadButton = new components.Button({
        midi: [0x90 + channel, loadNote], group: groupName,
        input: function(ch, control, val, st, grp) {
            if (val === 0) { return; }
            const deck = NumarkeredNS6.Decks[script.deckFromGroup(grp)];
            if (deck && deck.shiftButton && deck.shiftButton.state) { engine.setValue(grp, "eject", 1); } else { engine.setValue(grp, "LoadSelectedTrack", 1); }
        }
    });

    this.manageChannelIndicator = () => {
        const isWarning = engine.getValue(theDeck.group, "end_of_track") > 0; // ⚡ Mixxx decide o tempo!

        if (isWarning) {
            this.alternating = !this.alternating;
            midi.sendShortMsg(0xB0, 0x1D + channel, this.alternating ? 0x7F : 0x0);
        } else {
            midi.sendShortMsg(0xB0, 0x1D + channel, 0x7F);
        }
    };
    engine.makeConnection(this.group, "track_loaded", function(val) {
        if (val === 0) {
            if (theDeck.blinkTimer !== 0) { engine.stopTimer(theDeck.blinkTimer); }
            theDeck.blinkTimer = 0;
            this.previouslyLoaded = 0;
            return;
        }
        NumarkeredNS6.syncTransportIntentAfterTrackLoad(theDeck, this.group);
        if (!this.previouslyLoaded) {
            theDeck.blinkTimer = engine.beginTimer(NumarkeredNS6.blinkInterval, function() {
                theDeck.blinkTimer = 0;
                theDeck.manageChannelIndicator();
            }, true);
        }
        this.previouslyLoaded=val;
    }.bind(this));

    this.pitchBendMinus = new components.Button({midi: [0x90+channel, 0x18, 0xB0+channel, 0x3D], key: "rate_temp_down", shift: function() { this.inkey = "rate_temp_down_small"; }, unshift: function() { this.inkey = "rate_temp_down"; }});
    this.pitchBendPlus = new components.Button({midi: [0x90+channel, 0x19, 0xB0+channel, 0x3C], key: "rate_temp_up", shift: function() { this.inkey = "rate_temp_up_small"; }, unshift: function() { this.inkey = "rate_temp_up"; }});
    this.keylockButton = new components.Button({midi: [0x90+channel, 0x1B, 0xB0+channel, 0x10], type: components.Button.prototype.types.toggle, shift: function() { this.inKey="sync_key"; this.outKey="sync_key"; }, unshift: function() { this.inKey="keylock"; this.outKey="keylock"; }});
    this.bpmSlider = new components.Pot({
        midi: [0xB0 + channel, 0x01, 0xB0 + channel, 0x21],
        inKey: "rate", group: theDeck.group, invert: true,
        finePitchMode: false, normalRebaseMode: false, normalRebaseOffset: 0,
        lastFaderParameter: undefined,
        finePitchSensitivity: NumarkeredNS6.finePitchSensitivity,
        shift: function() {
            this.finePitchMode = true;
        },
        unshift: function() {
            if (this.finePitchMode) {
                this.finePitchMode = false;
                this.normalRebaseMode = true;
                this.normalRebaseOffset = engine.getParameter(this.group, this.inKey) -
                    (this.lastFaderParameter === undefined ? 0 : this.lastFaderParameter);
            }
        },
        input: function(ch, ctrl, value, status, group) {
            const rawValue = this.MSB !== undefined ? (this.MSB << 7) + value : value;
            let faderParameter = this.inValueScale(rawValue);
            if (this.invert) { faderParameter = 1 - faderParameter; }
            const rateBefore = engine.getParameter(this.group, this.inKey);

            if (this.finePitchMode) {
                if (this.lastFaderParameter !== undefined) {
                    engine.setParameter(this.group, this.inKey, NumarkeredNS6.finePitchParameterStep(
                        rateBefore, this.lastFaderParameter, faderParameter, this.finePitchSensitivity));
                }
            } else if (this.normalRebaseMode) {
                const rebasedParameter = Math.max(0, Math.min(1, faderParameter + this.normalRebaseOffset));
                engine.setParameter(this.group, this.inKey, rebasedParameter);
            } else {
                components.Pot.prototype.input.call(this, ch, ctrl, value, status, group);
            }
            this.lastFaderParameter = faderParameter;
        }
    });

    NumarkeredNS6.protectPotStartupState(this.bpmSlider);

    this.pitchLedHandler = engine.makeConnection(this.group, "rate", function(val) {
        // A centred 14-bit fader does not always produce binary zero (the
        // midpoint is 8192/16383). Treat a tiny ±0.02% window as centre so
        // the pitch-lock LED reflects the physical detent reliably.
        if (!NumarkeredNS6.isBooting) {
            midi.sendShortMsg(0xB0 + channel, 0x37, Math.abs(val) <= 0.0002 ? 0x7F : 0x00);
        }
    });
    this.pitchRange = new components.Button({
        midi: [0x90 + channel, 0x1A, 0xB0 + channel, 0x1E], key: "rateRange",
        input: function() {
            theDeck.rateRangeEntry = (theDeck.rateRangeEntry + 1) % NumarkeredNS6.rateRanges.length;
            engine.setValue(this.group, "rateRange", NumarkeredNS6.rateRanges[theDeck.rateRangeEntry]);
            this.send(0x7F); NumarkeredNS6.beginOneShot(50, () => this.send(0x00));
        },
        // The NS6 has a single RANGE indicator LED. Light it for the
        // controller's standard ±8% range; the other ranges remain selectable.
        output: function(val) { this.send(Math.abs(val - 0.08) < 0.0001 ? 0x7F : 0x00); }
    });

    this.reconnectComponents(function(c) { if (c.group === undefined || c.group === "") { c.group = groupName; } });
    this.shutdown = function() {
        this.pitchLedHandler.disconnect();
        midi.sendShortMsg(0xB0+channel, 0x37, 0);
        midi.sendShortMsg(0xB0+channel, NumarkeredNS6.pitchTakeoverLED.UP, 0x00);
        midi.sendShortMsg(0xB0+channel, NumarkeredNS6.pitchTakeoverLED.DOWN, 0x00);
        this.pitchRange.send(0); this.keylockButton.send(0); this.syncButton.send(0);
        this.pitchBendPlus.send(0); this.pitchBendMinus.send(0); this.cueButton.send(0);
        this.playButton.send(0); this.shiftButton.send(0);
        if (theDeck.cueIntentSyncTimer !== 0) { engine.stopTimer(theDeck.cueIntentSyncTimer); }
        theDeck.cueIntentSyncTimer = 0;
        if (theDeck.blinkTimer !== 0) { engine.stopTimer(theDeck.blinkTimer); }
        theDeck.blinkTimer = 0;
        midi.sendShortMsg(0xB0, 0x1D+channel, 0);
    };
};

NumarkeredNS6.Deck.prototype = Object.create(components.Deck.prototype);
NumarkeredNS6.Deck.prototype.constructor = NumarkeredNS6.Deck;


// =======================================================
// 🎛️ JOG PROCESSING (HEAVY CDJ-STYLE ROTATION)
// =======================================================
// ===== SENSITIVITY SETTINGS - ORIGINAL NS6 =====
// =======================================================
// 🎛️ JOG PROCESSING (HEAVY CDJ-STYLE ROTATION)
// =======================================================

// CDJ mode: while playing, the platter pitch-bends; while stopped, it scrubs.
// The NS6 reports platter movement every ~5 ms, so nudge gain must stay low.
NumarkeredNS6.cdjScrubWeight = 4;
NumarkeredNS6.cdjNudgeDivisor = 30;
NumarkeredNS6.pitchBendSensitivity = 5;

NumarkeredNS6.jogMove14bit = function(ch, ctrl, val, st, grp) {
    // var deckNum = script.deckFromGroup(grp);
    // Replace `var deckNum = script.deckFromGroup(grp);` with:
    const deckNum = NumarkeredNS6.groupToDeck[grp];
    const deck = NumarkeredNS6.Decks[deckNum];
    const diag = NumarkeredNS6.jogMidiDiag[deckNum];
    if (diag && deck && deck.jogTouched) {
        const packetAt = Date.now();
        if (diag.lastPacketAt) { diag.maxInterPacketMs = Math.max(diag.maxInterPacketMs, packetAt - diag.lastPacketAt); }
        diag.lastPacketAt = packetAt;
        if (ctrl === 0x00) { diag.msbPackets++; } else if (ctrl === 0x20) { diag.lsbPackets++; }
    }

    if (ctrl === 0x00) { NumarkeredNS6.jogMSB[deckNum] = val; }
    if (ctrl === 0x20) { NumarkeredNS6.jogLSB[deckNum] = val; }
    const fullValue = (NumarkeredNS6.jogMSB[deckNum] << 7) | NumarkeredNS6.jogLSB[deckNum];
    if (ctrl !== 0x20) {
        if (deck && deck.jogTouched) { NumarkeredNS6.recordJogMidiTrace(diag, ctrl, val, fullValue, null); }
        return;
    }
    if (NumarkeredNS6.lastJogValue[deckNum] === -1) {
        NumarkeredNS6.lastJogValue[deckNum] = fullValue;
        if (diag && deck && deck.jogTouched) {
            diag.processedSamples++;
            NumarkeredNS6.recordJogMidiTrace(diag, ctrl, val, fullValue, null);
        }
        return;
    }

    let delta = fullValue - NumarkeredNS6.lastJogValue[deckNum];
    if (delta > 8192) { delta -= 16384; } else if (delta < -8192) { delta += 16384; }
    if (deck && deck.jogTouched) { NumarkeredNS6.recordJogMidiTrace(diag, ctrl, val, fullValue, delta); }
    if (diag && deck && deck.jogTouched && Math.abs(delta) >= NumarkeredNS6.jogTraceDeltaThreshold && !diag.pendingRawTrace) {
        diag.pendingRawTrace = diag.rawEventHistory.slice();
        diag.pendingRawTraceEvents = NumarkeredNS6.jogTraceFutureEvents;
    }
    // Reject an impossible jump, but rebase to that sample. Keeping the old position here can make every
    // later delta look impossible until the platter eventually catches up.
    if (Math.abs(delta) > NumarkeredNS6.maxJogDelta) {
        if (diag && deck && deck.jogTouched) { diag.rejectedSamples++; }
        NumarkeredNS6.lastJogValue[deckNum] = fullValue;
        return;
    }
    NumarkeredNS6.lastJogValue[deckNum] = fullValue;
    if (diag && deck && deck.jogTouched) {
        diag.processedSamples++;
        diag.maxAbsDelta = Math.max(diag.maxAbsDelta, Math.abs(delta));
        if (delta === 0) { diag.zeroSamples++; } else {
            if (diag.movingSamples === 0) {
                diag.minDelta = delta;
                diag.maxDelta = delta;
            } else {
                diag.minDelta = Math.min(diag.minDelta, delta);
                diag.maxDelta = Math.max(diag.maxDelta, delta);
            }
        }
        if (delta !== 0) {
            diag.movingSamples++;
            if (delta > 0) { diag.forwardSamples++; diag.forwardDelta += delta; } else { diag.backwardSamples++; diag.backwardDelta += -delta; }
        }
    }
    if (!deck) { return; }

    if (deck.jogTouched && delta !== 0) {
        NumarkeredNS6.recordJogRate(deck, engine.getValue(grp, "scratch2"), Date.now());
    }

    // Continue following the platter's real inertia after touch release.
    // Hand off only after the encoder has been quiet for the release interval.
    if (!deck.jogTouched && deck.scratchReleasePending) {
        if (deck.spinCandidateDirection && delta * deck.spinCandidateDirection > 0) {
            const now = Date.now();
            if (!deck.spinConfirmed) {
                if (!deck.spinTailStartedAt) { deck.spinTailStartedAt = now; }
                deck.spinTailDelta += Math.abs(delta);
                if (now - deck.spinTailStartedAt >= NumarkeredNS6.spinMinCoastMs &&
                        deck.spinTailDelta >= NumarkeredNS6.spinMinCoastDelta) {
                    deck.spinConfirmed = true;
                    print(`NS6 platter spin confirmed deck=${  deckNum  } direction=${
                        deck.spinCandidateDirection  } tailMs=${  now - deck.spinTailStartedAt
                    } tailDelta=${  deck.spinTailDelta}`);
                    if (deck.spinCandidateDirection > 0 && deck.wasPlayingBeforeScratch && !deck.spinRampStarted) {
                        engine.scratchDisable(deckNum, true);
                        deck.spinRampStarted = true;
                    }
                }
            }
        } else if (deck.spinCandidateDirection && delta !== 0 && !deck.spinConfirmed) {
            deck.spinCandidateDirection = 0;
            deck.spinTailStartedAt = 0;
            deck.spinTailDelta = 0;
            print(`NS6 platter spin candidate canceled by opposite tail deck=${  deckNum}`);
        }
        if (engine.isScratching(deckNum) && !deck.isAutoScrubbing) {
            engine.scratchTick(deckNum, NumarkeredNS6.scratchDeltaForDjaySensitivity(delta));
            if (diag && delta !== 0) {
                diag.scratchTickCalls++;
                diag.scratchTickAbsSum += Math.abs(delta);
            }
        }
        // Only a confirmed spin may ramp to deck rate; reverse spins first
        // coast close to zero so the forward target does not brake them.
        if (deck.spinConfirmed && deck.spinCandidateDirection < 0 && !deck.spinRampStarted &&
                engine.getValue(grp, "scratch2") >= -NumarkeredNS6.backspinRampStartRate) {
            engine.scratchDisable(deckNum, true);
            deck.spinRampStarted = true;
        }
        NumarkeredNS6.scheduleScratchHandoff(deckNum, deck, grp);
        return;
    }

    // Discard late packets after the completed handoff instead of turning
    // them into an unintended nudge.
    if (!deck.jogTouched && deck.ignoreJogTail) { return; }

    // 1. SKIP MODE (protected beatjump via platter).
    if (deck.skipMode) {
        if (deck.skipAccumulator === undefined) { deck.skipAccumulator = 0; }
        deck.skipAccumulator += delta;
        if (deck.skipAccumulator > 30) { engine.setValue(grp, "beatjump_1_forward", 1); deck.skipAccumulator = 0; } else if (deck.skipAccumulator < -30) { engine.setValue(grp, "beatjump_1_backward", 1); deck.skipAccumulator = 0; }
        return;
    }

    // 2. SLIP MODE (beatgrid adjustment).
    if (deck.gridSlipMode) {
        if (deck.gridSlipAccumulator === undefined) { deck.gridSlipAccumulator = 0; }
        deck.gridSlipAccumulator += delta;
        const slipThreshold = 25;
        if (deck.gridSlipAccumulator > slipThreshold) {
            engine.setValue(grp, "beats_translate_later", 1);
            engine.setValue(grp, "beats_translate_later", 0);
            deck.gridSlipAccumulator = 0;
        } else if (deck.gridSlipAccumulator < -slipThreshold) {
            engine.setValue(grp, "beats_translate_earlier", 1);
            engine.setValue(grp, "beats_translate_earlier", 0);
            deck.gridSlipAccumulator = 0;
        }
        return;
    }

    // 3. ADJUST MODE (stretch the beatgrid).
    if (deck.gridAdjustMode) {
        if (deck.gridAdjustAccumulator === undefined) { deck.gridAdjustAccumulator = 0; }
        deck.gridAdjustAccumulator += delta;
        const adjustThreshold = 30;
        if (deck.gridAdjustAccumulator > adjustThreshold) {
            engine.setValue(grp, "beats_adjust_slower", 1);
            engine.setValue(grp, "beats_adjust_slower", 0);
            deck.gridAdjustAccumulator = 0;
        } else if (deck.gridAdjustAccumulator < -adjustThreshold) {
            engine.setValue(grp, "beats_adjust_faster", 1);
            engine.setValue(grp, "beats_adjust_faster", 0);
            deck.gridAdjustAccumulator = 0;
        }
        return;
    }

    // --------------------------------------------------------
    // 4. SEPARATE SCRATCH FROM NUDGE
    // --------------------------------------------------------

    // If the touch sensor (jogTouch14bit) enabled the motor...
    if (engine.isScratching(deckNum) && !deck.isAutoScrubbing) {
        // ...drag the track (scratch mode).
        engine.scratchTick(deckNum, NumarkeredNS6.scratchDeltaForDjaySensitivity(delta));
        if (diag && deck.jogTouched && delta !== 0) {
            diag.scratchTickCalls++;
            diag.scratchTickAbsSum += Math.abs(delta);
        }
    } else {
        // If the platter is not touched (or scratch mode is disabled)...
        if (engine.getValue(grp, "play") > 0) {
            // CDJ nudge: gentle for slow movements, stronger as rotation speeds up.
            engine.setValue(grp, "jog", delta / NumarkeredNS6.cdjNudgeDivisor);
        } else {
            // PAUSED TRACK: scrub with the CDJ "Timer Sniper" engine.
            if (!deck.isAutoScrubbing) {
                const heavyResolution = NumarkeredNS6.scratchSettings.jogResolution * NumarkeredNS6.cdjScrubWeight;
                engine.scratchEnable(deckNum, heavyResolution, 33.33, NumarkeredNS6.scratchSettings.alpha, NumarkeredNS6.scratchSettings.beta);
                deck.isAutoScrubbing = true;
            }
            engine.scratchTick(deckNum, NumarkeredNS6.scratchDeltaForDjaySensitivity(delta));

            // This timer clears the audio when platter movement stops.
            if (deck.scrubTimer !== undefined && deck.scrubTimer !== 0) { engine.stopTimer(deck.scrubTimer); }
            deck.scrubTimer = engine.beginTimer(100, function() {
                engine.scratchDisable(deckNum);
                deck.isAutoScrubbing = false;
                deck.scrubTimer = 0;
            }, true);
        }
    }
};

NumarkeredNS6.scratchButtonInput = function(ch, ctrl, val, st, grp) {
    if (val === 0) { return; }

    const deckNum = script.deckFromGroup(grp);
    const deck = NumarkeredNS6.Decks[deckNum];
    if (!deck) { return; }

    // Toggle the mode in Mixxx's state.
    deck.scratchMode = !deck.scratchMode;

    // 🎯 Restore the LED to the correct address (0x12).
    midi.sendShortMsg(0xB0 + deck.midiChannel, 0x12, deck.scratchMode ? 0x7F : 0x00);
};

NumarkeredNS6.scheduleScratchHandoff = function(deckNum, deck, grp) {
    if (deck.scratchReleaseTimer !== undefined && deck.scratchReleaseTimer !== 0) {
        engine.stopTimer(deck.scratchReleaseTimer);
    }
    if (!deck.scratchReleasePending) { return; }
    const resumePlayback = (typeof deck.transportWantsPlay === "boolean")
        ? deck.transportWantsPlay : (deck.scratchResumeIntent || deck.wasPlayingBeforeScratch);
    const quietDelay = deck.spinCandidateDirection
        ? NumarkeredNS6.spinCandidateQuietMs : NumarkeredNS6.scratchReleaseDelayMs;
    deck.scratchReleaseTimer = engine.beginTimer(quietDelay, function() {
        deck.scratchReleaseTimer = 0;
        if (deck.jogTouched) { return; }
        if (deck.spinCandidateDirection && !deck.spinConfirmed) {
            deck.scratchReleasePending = false;
            if (!deck.spinRampStarted) { engine.scratchDisable(deckNum, false); }
            deck.spinRampStarted = false;
            deck.spinCandidateDirection = 0;
            deck.spinConfirmed = false;
            deck.wasPlayingBeforeScratch = false;
            deck.ignoreJogTail = true;
            print(`NS6 short platter release; returning to playback deck=${  deckNum
            } tailMs=${  deck.spinTailStartedAt ? Date.now() - deck.spinTailStartedAt : 0
            } tailDelta=${  deck.spinTailDelta || 0}`);
            deck.scratchReleaseTimer = engine.beginTimer(NumarkeredNS6.scratchReleaseDelayMs, function() {
                deck.scratchReleaseTimer = 0;
                deck.ignoreJogTail = false;
            }, true);
            NumarkeredNS6.scheduleScratchPlaybackRecovery(deckNum, deck, grp, resumePlayback);
            return;
        }
        deck.scratchReleasePending = false;
        if (!deck.spinRampStarted) {
            engine.scratchDisable(deckNum, deck.spinConfirmed && deck.wasPlayingBeforeScratch);
        }
        deck.spinRampStarted = false;
        deck.spinCandidateDirection = 0;
        deck.spinConfirmed = false;
        deck.ignoreJogTail = false;
        print(`NS6 handoff complete deck=${  deckNum  } play=${  engine.getValue(grp, "play")  } scratch=${  engine.isScratching(deckNum)  } rate=${  engine.getValue(grp, "scratch2")}`);
        // The spin ramp has started; let Mixxx finish it toward deck rate.
        deck.wasPlayingBeforeScratch = false;
        deck.ignoreJogTail = true;
        deck.scratchReleaseTimer = engine.beginTimer(NumarkeredNS6.scratchReleaseDelayMs, function() {
            deck.scratchReleaseTimer = 0;
            deck.ignoreJogTail = false;
        }, true);
        // Scratch never sends a Play/Pause command. Let scratchDisable return
        // playback ownership directly to Mixxx; manufacturing a Play press
        // here can restart/drag the track after an otherwise normal scratch.
        NumarkeredNS6.scheduleScratchPlaybackRecovery(deckNum, deck, grp, resumePlayback);
    }, true);
};

// Recover only if Mixxx dropped its Play control during a scratch handoff.
// This never toggles a deck that was paused before the jog was touched.
NumarkeredNS6.scheduleScratchPlaybackRecovery = function(deckNum, deck, grp, resumePlayback) {
    if (!resumePlayback) { return; }
    if (deck.playbackGuardTimer !== undefined && deck.playbackGuardTimer !== 0) {
        engine.stopTimer(deck.playbackGuardTimer);
    }
    deck.playbackGuardTimer = engine.beginTimer(NumarkeredNS6.scratchPlaybackRecoveryMs, function() {
        deck.playbackGuardTimer = 0;
        if (deck.jogTouched) { return; }
        if (deck.transportWantsPlay === false) { return; }
        if (engine.getValue(grp, "play") === 0) {
            print(`NS6: restoring lost Play state after scratch handoff on deck ${  deckNum}`);
            engine.setValue(grp, "play", 1);
        }
        deck.scratchResumeIntent = false;
    }, true);
};

// End an ordinary scratch immediately; spin releases start Mixxx's native
// ramp at touch-off so the moving platter can decelerate into normal playback.
NumarkeredNS6.releaseScratchToPlayback = function(deckNum, deck, grp) {
    // The touch-start state is authoritative. The current control value can
    // reflect an internal scratch transition, not an intention to start a
    // track that was paused.
    const resume = (typeof deck.transportWantsPlay === "boolean")
        ? deck.transportWantsPlay
        : ((deck.scratchResumeIntent || deck.wasPlayingBeforeScratch) || engine.getValue(grp, "play") > 0);
    engine.scratchDisable(deckNum, false);
    return resume;
};

NumarkeredNS6.forceJogRelease = function(deckNum, deck, grp, reason) {
    ["scrubTimer", "scratchReleaseTimer", "playbackGuardTimer"].forEach(function(timerName) {
        if (deck[timerName] !== undefined && deck[timerName] !== 0) { engine.stopTimer(deck[timerName]); }
        deck[timerName] = 0;
    });
    if (deck.jogTouched || deck.scratchReleasePending || deck.isAutoScrubbing || engine.isScratching(deckNum)) {
        print(`NS6 scratch resync deck=${  deckNum  } reason=${  reason}`);
        NumarkeredNS6.releaseScratchToPlayback(deckNum, deck, grp);
    }
    deck.jogTouched = false;
    deck.scratchReleasePending = false;
    deck.wasPlayingBeforeScratch = false;
    deck.scratchResumeIntent = false;
    deck.spinCandidateDirection = 0;
    deck.spinConfirmed = false;
    deck.spinRampStarted = false;
    deck.spinTailStartedAt = 0;
    deck.spinTailDelta = 0;
    deck.isAutoScrubbing = false;
    deck.ignoreJogTail = true;
    deck.scratchReleaseTimer = engine.beginTimer(NumarkeredNS6.scratchReleaseDelayMs, function() {
        deck.scratchReleaseTimer = 0;
        deck.ignoreJogTail = false;
    }, true);
};

NumarkeredNS6.jogTouch14bit = function(ch, ctrl, val, st, grp) {
    const deckNum = NumarkeredNS6.groupToDeck[grp];
    const deck = NumarkeredNS6.Decks[deckNum];
    if (!deck) { return; }

    // Touch takes control of the motor; the scrub timer must not stop it.
    if (deck.scrubTimer !== undefined && deck.scrubTimer !== 0) {
        engine.stopTimer(deck.scrubTimer);
        deck.scrubTimer = 0;
    }
    deck.isAutoScrubbing = false;

    if ((val > 0) && deck.scratchMode) {
        // Touch is a state, not a retrigger. A repeated Note On while already
        // touched must not disable scratch and briefly hand playback back.
        if (deck.jogTouched) {
            print(`NS6 repeated jog touch deck=${  deckNum  } value=${  val  } keeping scratch active`);
            return;
        }
        const playbackGuardPending = deck.playbackGuardTimer !== undefined && deck.playbackGuardTimer !== 0;
        const preserveResumeIntent = engine.getValue(grp, "play") > 0 ||
            (playbackGuardPending && deck.scratchResumeIntent === true && deck.transportWantsPlay === true);
        if (deck.scratchReleaseTimer !== undefined && deck.scratchReleaseTimer !== 0) {
            engine.stopTimer(deck.scratchReleaseTimer);
            deck.scratchReleaseTimer = 0;
        }
        if (deck.playbackGuardTimer !== undefined && deck.playbackGuardTimer !== 0) {
            engine.stopTimer(deck.playbackGuardTimer);
            deck.playbackGuardTimer = 0;
        }
        deck.jogTouched = true;
        NumarkeredNS6.jogMidiDiag[deckNum] = {
            deckNum: deckNum, startedAt: Date.now(), msbPackets: 0, lsbPackets: 0,
            processedSamples: 0, movingSamples: 0, zeroSamples: 0, rejectedSamples: 0,
            maxAbsDelta: 0, minDelta: 0, maxDelta: 0,
            scratchTickCalls: 0, scratchTickAbsSum: 0,
            forwardSamples: 0, backwardSamples: 0, forwardDelta: 0, backwardDelta: 0,
            maxInterPacketMs: 0, lastPacketAt: 0,
            rawEventHistory: [], pendingRawTrace: null, pendingRawTraceEvents: 0
        };
        deck.spinCandidateDirection = 0;
        deck.spinConfirmed = false;
        deck.spinRampStarted = false;
        deck.spinTailStartedAt = 0;
        deck.spinTailDelta = 0;
        deck.scratchReleasePending = false;
        deck.wasPlayingBeforeScratch = preserveResumeIntent;
        deck.scratchResumeIntent = preserveResumeIntent;
        deck.transportWantsPlay = preserveResumeIntent;
        deck.jogRateSamples = [];
        NumarkeredNS6.recordJogRate(deck, engine.getValue(grp, "scratch2"), Date.now());
        deck.ignoreJogTail = false;
        print(`NS6 handoff touch deck=${  deckNum  } play=${  deck.wasPlayingBeforeScratch ? 1 : 0}`);
        engine.scratchEnable(deckNum, NumarkeredNS6.scratchSettings.jogResolution, 33.33, NumarkeredNS6.scratchSettings.alpha, NumarkeredNS6.scratchSettings.beta);
    } else {
        // The NS6 occasionally sends an extra Note Off without a matching
        // Note On. Never let this stray event stop scratch or change deck
        // playback state.
        if (!deck.jogTouched) {
            return;
        }
        const jogDiag = NumarkeredNS6.jogMidiDiag[deckNum];
        if (jogDiag) {
            NumarkeredNS6.flushJogMidiTrace(jogDiag);
            print(`NS6 MIDI jog capture deck=${  deckNum
            } durationMs=${  Date.now() - jogDiag.startedAt
            } packetsMSB=${  jogDiag.msbPackets  } packetsLSB=${  jogDiag.lsbPackets
            } processed=${  jogDiag.processedSamples  } moving=${  jogDiag.movingSamples
            } zero=${  jogDiag.zeroSamples  } maxAbsDelta=${  jogDiag.maxAbsDelta
            } minDelta=${  jogDiag.minDelta  } maxDelta=${  jogDiag.maxDelta
            } scratchTicks=${  jogDiag.scratchTickCalls  } tickAbsSum=${  jogDiag.scratchTickAbsSum
            } forward=${  jogDiag.forwardSamples  }/${  jogDiag.forwardDelta
            } backward=${  jogDiag.backwardSamples  }/${  jogDiag.backwardDelta
            } rejected=${  jogDiag.rejectedSamples  } maxGapMs=${  jogDiag.maxInterPacketMs}`);
            NumarkeredNS6.jogMidiDiag[deckNum] = null;
        }
        deck.jogTouched = false;
        const releaseRate = engine.getValue(grp, "scratch2");
        NumarkeredNS6.recordJogRate(deck, releaseRate, Date.now());
        const releaseAcceleration = NumarkeredNS6.getJogAcceleration(deck);
        print(`NS6 handoff release deck=${  deckNum  } play=${  engine.getValue(grp, "play")  } scratch=${  engine.isScratching(deckNum)  } rate=${  releaseRate  } accel=${  releaseAcceleration}`);
        if (Math.abs(releaseRate) >= NumarkeredNS6.spinReleaseRateThreshold) {
            // Keep scratch active in either direction until the platter's
            // remaining movement is consumed.
            deck.scratchReleasePending = true;
            deck.spinCandidateDirection = releaseRate < 0 ? -1 : 1;
            deck.spinConfirmed = false;
            deck.spinRampStarted = false;
            deck.spinTailStartedAt = 0;
            deck.spinTailDelta = 0;
            deck.ignoreJogTail = false;
            NumarkeredNS6.scheduleScratchHandoff(deckNum, deck, grp);
        } else {
            // Normal scratch release must not simulate another Play press or
            // wait for platter coasting; just hand playback back to Mixxx.
            const resumePlayback = (typeof deck.transportWantsPlay === "boolean")
                ? deck.transportWantsPlay : (deck.scratchResumeIntent || deck.wasPlayingBeforeScratch);
            deck.scratchReleasePending = false;
            deck.spinCandidateDirection = 0;
            deck.spinConfirmed = false;
            deck.spinRampStarted = false;
            NumarkeredNS6.releaseScratchToPlayback(deckNum, deck, grp);
            deck.wasPlayingBeforeScratch = false;
            deck.ignoreJogTail = true;
            deck.scratchReleaseTimer = engine.beginTimer(NumarkeredNS6.scratchReleaseDelayMs, function() {
                deck.scratchReleaseTimer = 0;
                deck.ignoreJogTail = false;
            }, true);
            NumarkeredNS6.scheduleScratchPlaybackRecovery(deckNum, deck, grp, resumePlayback);
        }
    }
};

NumarkeredNS6.reverseButtonInput = function(ch, ctrl, val, st, grp) {
    const deckNum = script.deckFromGroup(grp), deck = NumarkeredNS6.Decks[deckNum];
    if (!deck) { return; }
    if (deck.shiftButton.state) { engine.setValue(grp, "reverseroll", val > 0 ? 1 : 0); midi.sendShortMsg(0xB0 + deck.midiChannel, 0x16, val > 0 ? 0x7F : 0x00); return; }
    if (val > 0) { engine.setValue(grp, "reverse", !engine.getValue(grp, "reverse") ? 1 : 0); NumarkeredNS6.updateReverseLED(deckNum); }
};

NumarkeredNS6.loopHalveInput = function(c, ctrl, val, s, grp) { if (val > 0) { script.triggerControl(grp, "loop_halve", 1); } };
NumarkeredNS6.loopDoubleInput = function(c, ctrl, val, s, grp) { if (val > 0) { script.triggerControl(grp, "loop_double", 1); } };
NumarkeredNS6.loopMoveLeftInput = function(c, ctrl, val, s, grp) { if (val > 0) { script.triggerControl(grp, "beatjump_1_backward", 1); } };
NumarkeredNS6.loopMoveRightInput = function(c, ctrl, val, s, grp) { if (val > 0) { script.triggerControl(grp, "beatjump_1_forward", 1); } };

NumarkeredNS6.updateAutoLoopLEDs = function(deckNum) {
    if (NumarkeredNS6.isBooting) { return; } // 🛡️ Bloqueia durante a animação
    const group = `[Channel${  deckNum  }]`, isAuto = NumarkeredNS6.deckLoopMode[deckNum];
    const isEnabled = engine.getValue(group, "loop_enabled"), currentSize = Math.round(engine.getValue(group, "beatloop_size"));
    if (isAuto) {
        midi.sendShortMsg(0xB0 + deckNum, 0x19, (currentSize === 1) ? 0x01 : 0x00);
        midi.sendShortMsg(0xB0 + deckNum, 0x1A, (currentSize === 2) ? 0x01 : 0x00);
        midi.sendShortMsg(0xB0 + deckNum, 0x1B, (currentSize === 4) ? 0x01 : 0x00);
        midi.sendShortMsg(0xB0 + deckNum, 0x1C, (currentSize === 8) ? 0x01 : 0x00);
    } else {
        if (NumarkeredNS6.isProcessingHarmonic[deckNum]) { return; }
        const hasIn = engine.getValue(group, "loop_start_position") !== -1, isHarmSync = NumarkeredNS6.harmonicSyncActive[deckNum];
        midi.sendShortMsg(0xB0 + deckNum, 0x19, hasIn ? 0x02 : 0x00);
        midi.sendShortMsg(0xB0 + deckNum, 0x1A, isEnabled ? 0x02 : 0x00);
        midi.sendShortMsg(0xB0 + deckNum, 0x1C, isEnabled ? 0x02 : 0x00);
        midi.sendShortMsg(0xB0 + deckNum, 0x1B, isHarmSync ? 0x02 : 0x00);
    }
};

NumarkeredNS6.loopModeInput = function(ch, ctrl, val, st, grp) {
    if (val > 0) { const deckNum = st & 0x0F; NumarkeredNS6.deckLoopMode[deckNum] = !NumarkeredNS6.deckLoopMode[deckNum]; midi.sendShortMsg(0xB0 + deckNum, 0x18, NumarkeredNS6.deckLoopMode[deckNum] ? 0x01 : 0x02); engine.setValue(grp, "loop_clear", 1); NumarkeredNS6.updateAutoLoopLEDs(deckNum); }
};

NumarkeredNS6.loopOnOffInput = function(ch, ctrl, val, st, grp) {
    if (val > 0) {
        const deckMatch = /\[Channel([1-4])\]/.exec(grp);
        const deckNum = deckMatch ? Number(deckMatch[1]) : (st & 0x0F);
        const loopPanelKey = `show_loop_panel_${deckNum}`;
        const loopPanelOpen = engine.getValue("[Skin]", loopPanelKey) > 0;
        engine.setValue("[Skin]", loopPanelKey, loopPanelOpen ? 0 : 1);
        if (engine.getValue(grp, "loop_enabled")) {
            engine.setValue(grp, "reloop_toggle", 1);
            engine.setValue(grp, "reloop_toggle", 0);
        } else {
            engine.setValue(grp, "beatloop_activate", 1);
            engine.setValue(grp, "beatloop_activate", 0);
        }
    }
};

NumarkeredNS6.loopButtonInput = function(ch, ctrl, val, st, grp) {
    const deckNum = st & 0x0F, btnIdx = ctrl - 0x27;
    if (val > 0) {
        if (NumarkeredNS6.deckLoopMode[deckNum]) {
            const selSize = [0, 1, 2, 4, 8][btnIdx];
            if (engine.getValue(grp, "loop_enabled") && engine.getValue(grp, "beatloop_size") === selSize) { engine.setValue(grp, "loop_enabled", 0); } else { engine.setValue(grp, "beatloop_size", selSize); engine.setValue(grp, `beatloop_${  selSize  }_activate`, 1); }
        } else {
            const isLoopActive = engine.getValue(grp, "loop_enabled"), totSamples = engine.getValue(grp, "track_samples");
            switch (btnIdx) {
            case 1: if (isLoopActive) { const sPos = engine.getValue(grp, "loop_start_position"); if (sPos !== -1 && totSamples > 0) { engine.setValue(grp, "playposition", sPos / totSamples); } } else { engine.setValue(grp, "loop_in", 1); engine.setValue(grp, "loop_in", 0); } break;
            case 2: if (isLoopActive) { const ePos = engine.getValue(grp, "loop_end_position"); if (ePos !== -1 && totSamples > 0) { engine.setValue(grp, "playposition", ePos / totSamples); } } else { engine.setValue(grp, "loop_out", 1); engine.setValue(grp, "loop_out", 0); if (engine.getValue(grp, "loop_start_position") !== -1) { engine.setValue(grp, "loop_enabled", 1); } } break;
            case 3: NumarkeredNS6.isProcessingHarmonic[deckNum] = true; engine.setValue(grp, "sync_key", 1); midi.sendShortMsg(0xB0 + deckNum, 0x1B, 0x01); NumarkeredNS6.beginOneShot(300, function() { NumarkeredNS6.isProcessingHarmonic[deckNum] = false; NumarkeredNS6.harmonicSyncActive[deckNum] = true; NumarkeredNS6.updateAutoLoopLEDs(deckNum); }, function() { NumarkeredNS6.isProcessingHarmonic[deckNum] = false; }); return;
            case 4: engine.setValue(grp, "reloop_exit", 1); engine.setValue(grp, "reloop_exit", 0); break;
            }
        }
        NumarkeredNS6.updateAutoLoopLEDs(deckNum);
    }
};

NumarkeredNS6.touchStripInput = function(ch, ctrl, val, st, grp) { engine.setValue(grp, "playposition", val / 127.0); };
NumarkeredNS6.tapButtonInput = function(ch, ctrl, val, st, grp) { if (val === 0) { return; } script.triggerControl(grp, "bpm_tap", 1); };

// ==========================================================
// 🚀 ABSOLUTE BPM METER (four-deck view)
// ==========================================================
NumarkeredNS6.lastBpmLed = -1;
// `bpm` is already the effective, rate-adjusted BPM in Mixxx. Keep the
// centre precise without making it impossible to hit with a 14-bit fader.
NumarkeredNS6.bpmMeterCenterTolerance = 0.02;
NumarkeredNS6.bpmMeterLedValue = function(bpmLeft, bpmRight, rateRangeLeft, rateRangeRight) {
    if (bpmLeft <= 0 || bpmRight <= 0) { return 0; }
    const difference = bpmLeft - bpmRight;
    const center = 6;
    if (Math.abs(difference) <= NumarkeredNS6.bpmMeterCenterTolerance) { return center; }
    const pitchRange = Math.max(rateRangeLeft || 0, rateRangeRight || 0, 0.04);
    const meterStep = (Math.max(bpmLeft, bpmRight) * pitchRange) / 5;
    const offset = Math.ceil(Math.abs(difference) / meterStep);
    // The meter must move toward whichever deck is faster: left=fewer LEDs,
    // right=more LEDs; distance from center represents BPM difference.
    const ledValue = center + (difference > 0 ? -offset : offset);
    return Math.max(1, Math.min(11, ledValue));
};

NumarkeredNS6.updateBpmMeter = function() {
    if (NumarkeredNS6.isBooting) { return; } // 🛡️ Bloqueia durante a animação do Vegas Mode!

    // Get the exact deck numbers assigned to the visible layers.
    const left = NumarkeredNS6.leftDeck || 1;
    const right = NumarkeredNS6.rightDeck || 2;

    // Mixxx exposes `bpm` as the effective BPM: it already includes the
    // current pitch rate. Applying `rate` a second time doubles the pitch
    // effect and makes the indicator jump erratically.
    const leftGroup = `[Channel${  left  }]`;
    const rightGroup = `[Channel${  right  }]`;
    const bpm1 = engine.getValue(leftGroup, "bpm");
    const bpm2 = engine.getValue(rightGroup, "bpm");

    // The original NS6's two pitch arrows are a beatmatch guide, not the
    // NS6II's physical/software pitch-fader takeover indicator. Compare the
    // active left and right decks and point each side toward the matching BPM.
    [
        {deckNum: left, deckBpm: bpm1, otherBpm: bpm2},
        {deckNum: right, deckBpm: bpm2, otherBpm: bpm1}
    ].forEach(function(deck) {
        const arrows = NumarkeredNS6.pitchSyncArrowValues(deck.deckBpm, deck.otherBpm);
        midi.sendShortMsg(0xB0 + deck.deckNum, NumarkeredNS6.pitchTakeoverLED.UP, arrows.up);
        midi.sendShortMsg(0xB0 + deck.deckNum, NumarkeredNS6.pitchTakeoverLED.DOWN, arrows.down);
    });

    const ledValue = NumarkeredNS6.bpmMeterLedValue(
        bpm1,
        bpm2,
        engine.getValue(leftGroup, "rateRange"),
        engine.getValue(rightGroup, "rateRange")
    );

    // Send a command only when the LED position needs to change (saves CPU).
    if (ledValue !== NumarkeredNS6.lastBpmLed) {
        midi.sendShortMsg(0xB0, 0x36, ledValue);
        NumarkeredNS6.lastBpmLed = ledValue;
    }
};


// =======================================================
// 🎛️ DYNAMIC EFFECTS MODULE (FX)
// =======================================================

NumarkeredNS6.FX = {};
NumarkeredNS6.FX.updateLEDs = function() {
    if (NumarkeredNS6.isBooting) { return; } // 🛡️ Bloqueia durante a animação
    const shiftL = (NumarkeredNS6.Decks[1].shiftButton.state || NumarkeredNS6.Decks[3].shiftButton.state);
    midi.sendShortMsg(0xB0, 0x17, engine.getValue(`[EffectRack1_EffectUnit1_Effect${  shiftL ? "2" : "1"  }]`, "enabled") > 0 ? 0x01 : 0x00);
    const shiftR = (NumarkeredNS6.Decks[2].shiftButton.state || NumarkeredNS6.Decks[4].shiftButton.state);
    midi.sendShortMsg(0xB0, 0x2E, engine.getValue(`[EffectRack1_EffectUnit2_Effect${  shiftR ? "2" : "1"  }]`, "enabled") > 0 ? 0x01 : 0x00);
};

NumarkeredNS6.FX.init = function() {
    NumarkeredNS6.FX.toggleLeft = new components.Button({midi: [0x90, 0x2D], input: function(ch, ctrl, val) { if (val > 0) { const t = `[EffectRack1_EffectUnit1_Effect${  (NumarkeredNS6.Decks[1].shiftButton.state || NumarkeredNS6.Decks[3].shiftButton.state) ? "2" : "1"  }]`; engine.setValue(t, "enabled", !engine.getValue(t, "enabled")); } }});
    NumarkeredNS6.FX.toggleRight = new components.Button({midi: [0x90, 0x2F], input: function(ch, ctrl, val) { if (val > 0) { const t = `[EffectRack1_EffectUnit2_Effect${  (NumarkeredNS6.Decks[2].shiftButton.state || NumarkeredNS6.Decks[4].shiftButton.state) ? "2" : "1"  }]`; engine.setValue(t, "enabled", !engine.getValue(t, "enabled")); } }});
    NumarkeredNS6.FX.selectLeft = new components.Button({midi: [0xB0, 0x56], group: "[EffectRack1_EffectUnit1_Effect1]", input: function(ch, ctrl, val) { if (NumarkeredNS6.reconnectBurst.isActive()) { return; } const t = `[EffectRack1_EffectUnit1_Effect${  (NumarkeredNS6.Decks[1].shiftButton.state || NumarkeredNS6.Decks[3].shiftButton.state) ? "2" : "1"  }]`; engine.setValue(t, "meta", Math.max(0, Math.min(1, engine.getValue(t, "meta") + ((val === 0x01 || val < 64) ? 0.05 : -0.05)))); }});
    NumarkeredNS6.FX.selectRight = new components.Button({midi: [0xB0, 0x58], group: "[EffectRack1_EffectUnit2_Effect1]", input: function(ch, ctrl, val) { if (NumarkeredNS6.reconnectBurst.isActive()) { return; } const t = `[EffectRack1_EffectUnit2_Effect${  (NumarkeredNS6.Decks[2].shiftButton.state || NumarkeredNS6.Decks[4].shiftButton.state) ? "2" : "1"  }]`; engine.setValue(t, "meta", Math.max(0, Math.min(1, engine.getValue(t, "meta") + ((val === 0x01 || val < 64) ? 0.05 : -0.05)))); }});
    NumarkeredNS6.FX.encoderLeft = new components.Button({midi: [0xB0, 0x5A], group: "[EffectRack1_EffectUnit1_Effect1]", input: function(ch, ctrl, val) { const t = `[EffectRack1_EffectUnit1_Effect${  (NumarkeredNS6.Decks[1].shiftButton.state || NumarkeredNS6.Decks[3].shiftButton.state) ? "2" : "1"  }]`; engine.setValue(t, "effect_selector", (val === 0x01 || val < 64) ? 1 : -1); }});
    NumarkeredNS6.FX.encoderRight = new components.Button({midi: [0xB0, 0x5B], group: "[EffectRack1_EffectUnit2_Effect1]", input: function(ch, ctrl, val) { const t = `[EffectRack1_EffectUnit2_Effect${  (NumarkeredNS6.Decks[2].shiftButton.state || NumarkeredNS6.Decks[4].shiftButton.state) ? "2" : "1"  }]`; engine.setValue(t, "effect_selector", (val === 0x01 || val < 64) ? 1 : -1); }});

    engine.makeConnection("[EffectRack1_EffectUnit1_Effect1]", "enabled", NumarkeredNS6.FX.updateLEDs);
    engine.makeConnection("[EffectRack1_EffectUnit1_Effect2]", "enabled", NumarkeredNS6.FX.updateLEDs);
    engine.makeConnection("[EffectRack1_EffectUnit2_Effect1]", "enabled", NumarkeredNS6.FX.updateLEDs);
    engine.makeConnection("[EffectRack1_EffectUnit2_Effect2]", "enabled", NumarkeredNS6.FX.updateLEDs);
};

NumarkeredNS6.FX.Assign = {};
NumarkeredNS6.FX.RoutingTable = [
    {note: 0x3D, led: 0x44, unit: 1, target: "[Channel1]"}, {note: 0x3E, led: 0x45, unit: 2, target: "[Channel1]"},
    {note: 0x3F, led: 0x46, unit: 1, target: "[Channel2]"}, {note: 0x40, led: 0x47, unit: 2, target: "[Channel2]"},
    {note: 0x41, led: 0x48, unit: 1, target: "[Channel3]"}, {note: 0x42, led: 0x49, unit: 2, target: "[Channel3]"},
    {note: 0x43, led: 0x4A, unit: 1, target: "[Channel4]"}, {note: 0x44, led: 0x4B, unit: 2, target: "[Channel4]"},
    {note: 0x45, led: 0x4C, unit: 1, target: "[Master]"}, {note: 0x46, led: 0x4D, unit: 2, target: "[Master]"}
];

NumarkeredNS6.FX.initRouting = function() {
    NumarkeredNS6.FX.RoutingTable.forEach(function(cfg) {
        const group = `[EffectRack1_EffectUnit${  cfg.unit  }]`, key = `group_${  cfg.target  }_enable`;
        NumarkeredNS6.FX.Assign[`btn_${  cfg.unit  }_${  cfg.target.replace(/[[\]]/g, "")}`] = new components.Button({
            midi: [0x90, cfg.note], group: group, key: key,
            input: function(ch, ctrl, val, st, grp) { if (val > 0) { engine.setValue(grp, key, !engine.getValue(grp, key)); } }
        });
        const fxConn = engine.makeConnection(group, key, function(v) { if (!NumarkeredNS6.isBooting) { midi.sendShortMsg(0xB0, cfg.led, v > 0 ? 0x7F : 0x00); } });
        if (fxConn) { fxConn.trigger(); }
    });
};


// =======================================================
// 🌙 SHUTDOWN
// =======================================================

NumarkeredNS6.shutdown = function() {
    NumarkeredNS6.shuttingDown = true;
    NumarkeredNS6.deckLayerConnections.forEach(function(connection) { connection.disconnect(); });
    NumarkeredNS6.deckLayerConnections = [];
    NumarkeredNS6.reconnectBurst.cancel();
    // 1. Stop all timers immediately.
    if (NumarkeredNS6.displayTimer !== 0) { engine.stopTimer(NumarkeredNS6.displayTimer); }
    if (NumarkeredNS6.navTimer !== 0) { engine.stopTimer(NumarkeredNS6.navTimer); }
    if (NumarkeredNS6.blinkTimer !== 0) { engine.stopTimer(NumarkeredNS6.blinkTimer); }
    if (NumarkeredNS6.animTimer !== 0) { engine.stopTimer(NumarkeredNS6.animTimer); }
    if (NumarkeredNS6.parachuteTimer !== 0) { engine.stopTimer(NumarkeredNS6.parachuteTimer); }
    if (NumarkeredNS6.startupWakeTimer !== 0) { engine.stopTimer(NumarkeredNS6.startupWakeTimer); }
    NumarkeredNS6.displayTimer = 0;
    NumarkeredNS6.navTimer = 0;
    NumarkeredNS6.blinkTimer = 0;
    NumarkeredNS6.animTimer = 0;
    NumarkeredNS6.parachuteTimer = 0;
    NumarkeredNS6.startupWakeTimer = 0;
    NumarkeredNS6.pendingTimers.forEach(function(pending) {
        engine.stopTimer(pending.id);
        if (pending.onCancel) { pending.onCancel(); }
    });
    NumarkeredNS6.pendingTimers = [];
    for (let volumeChannel = 1; volumeChannel <= 4; volumeChannel++) {
        if (NumarkeredNS6.Decks[volumeChannel]) { NumarkeredNS6.Decks[volumeChannel].bpmSlider.cancelStartupTimer(); }
    }
    // Release the platter motors and cancel each deck's scrub timer.
    for (let deckNum = 1; deckNum <= 4; deckNum++) {
        var deck = NumarkeredNS6.Decks[deckNum];
        if (!deck) { continue; }
        ["scrubTimer", "scratchReleaseTimer", "playbackGuardTimer", "cueIntentSyncTimer", "cueGuardTimer", "blinkTimer"].forEach(function(timerName) {
            if (deck[timerName] !== undefined && deck[timerName] !== 0) {
                engine.stopTimer(deck[timerName]);
                deck[timerName] = 0;
            }
        });
        deck.scratchReleasePending = false;
        deck.isAutoScrubbing = false;
        engine.scratchDisable(deckNum);
    }

    // Clear mapped LEDs only; blanket CC writes also touch the controller's non-LED state.
    [0x01, 0x03, 0x04, 0x05, 0x08, 0x17, 0x2E, 0x36].forEach(function(cc) {
        midi.sendShortMsg(0xB0, cc, 0);
    });
    for (let fxLed = 0x44; fxLed <= 0x4D; fxLed++) { midi.sendShortMsg(0xB0, fxLed, 0); }
    [0x02, 0x03].forEach(function(note) { midi.sendShortMsg(0x80, note, 0); });
    const deckLeds = [0x07, 0x08, 0x09, 0x10, 0x12, 0x15, 0x16, 0x18,
        0x19, 0x1A, 0x1B, 0x1C, 0x1E, 0x21, 0x37, 0x3A, 0x3C, 0x3D, 0x4E];
    for (var deckChannel = 1; deckChannel <= 4; deckChannel++) {
        for (let hotcueLed = 0x0B; hotcueLed <= 0x0F; hotcueLed++) { midi.sendShortMsg(0xB0 + deckChannel, hotcueLed, 0); }
        deckLeds.forEach(function(cc) { midi.sendShortMsg(0xB0 + deckChannel, cc, 0); });
    }

    // 3. Restore Mixxx's original crossfader curve.
    if (!NumarkeredNS6.crossfaderChanged || (NumarkeredNS6.Mixer && NumarkeredNS6.Mixer.changeCrossfaderContour && NumarkeredNS6.Mixer.changeCrossfaderContour.state)) {
        Object.keys(NumarkeredNS6.storedCrossfaderParams).forEach(function(ctrl) { engine.setValue("[Mixer Profile]", ctrl, NumarkeredNS6.storedCrossfaderParams[ctrl]); });
    }

    // 4. Final SysEx signal.
    midi.sendSysexMsg([0xF0, 0x00, 0x01, 0x3F, 0x7F, 0x79, 0x60, 0x00, 0x01, 0x49, 0x01, 0x00, 0x00, 0x00, 0x00, 0xF7], 16);
    print("Numark NS6: shutdown complete.");
};
