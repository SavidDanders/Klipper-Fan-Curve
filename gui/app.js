// The fan curve editor page. Talks to Moonraker on the same address.
//
// This file may be distributed under the terms of the GNU GPLv3 license.
import * as cfg from './config.js'
import { drawChart } from './chart.js'
import { fanIcon } from './fanicon.js'
import { icon } from './icons.js'
import { useColors } from './theme.js'

const $ = (id) => document.getElementById(id)
const POLL_MS = 2000
const HIDE_MS = 8000
const SLOW_MS = 2000
const DOUBLE_CLICK_MS = 400
const DRAFT = 'fan_curve_draft'
const PAGE = 'fan_curve_page'
const STOPPED = 'Klipper has stopped:'
const EMBEDDED = window !== top

const state = {
    klippy: 'disconnected', // Klipper's own state, such as "ready"
    printing: false,
    mainFile: 'printer.cfg',
    loaded: {},             // config Klipper is running with
    files: {},              // printer.cfg and every file it includes
    fileText: '',           // fan_curve.cfg as last read or saved
    offered: {},            // sensors the editor can add
    groups: [],
    current: 0,
    temps: {},              // sensor name -> temperature
    objects: {},            // sensor name -> Klipper object name
    running: {},            // fan section -> { speed, rpm, stalled }
    toldStalled: {},        // fan section -> whether a warning was shown
    drawn: false,
    dirty: false,
    needsRestart: false,
    lastSeen: '',           // Klipper's state at the last poll
}
let refreshLive = () => {}
let recheck = () => {}
let lastTab = {} // the group button clicked last, to notice double-clicks

// ---- Moonraker

async function request(path, options = {}) {
    let response
    try {
        response = await fetch(path, { cache: 'no-store', ...options })
    } catch {
        throw new Error("Can't reach the printer. Check that it is on.")
    }
    if (response.status === 401)
        throw new Error('Moonraker needs a login, which this page does not'
            + ' support. Add this device to trusted_clients in moonraker.conf.')
    return response
}

async function api(path, body) {
    const response = await request(path, body && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok)
        throw new Error(data.error?.message ?? `Moonraker error ${response.status}`)
    return data.result
}

async function readFile(name) {
    const path = name.split('/').map(encodeURIComponent).join('/')
    const response = await request(`/server/files/config/${path}`)
    if (response.status === 404) return ''
    if (!response.ok) throw new Error(`Can't read ${name}`)
    return response.text()
}

// The only thing this page ever writes. All other config files are the user's.
async function writeFanFile(text) {
    const form = new FormData()
    form.append('root', 'config')
    form.append('file', new Blob([text], { type: 'text/plain' }), cfg.CONFIG_FILE)
    const response = await request('/server/files/upload',
        { method: 'POST', body: form })
    if (!response.ok) throw new Error(`Can't save ${cfg.CONFIG_FILE}`)
}

// Read printer.cfg and everything it includes
async function readAllFiles() {
    const files = {}
    const list = api('/server/files/list?root=config')
    let next = [state.mainFile]
    while (next.length) {
        const [listed, ...texts] = await Promise.all([list, ...next.map(readFile)])
        next.forEach((name, i) => { files[name] = texts[i] })
        const found = next.flatMap((name) => cfg.includedFiles(name, files[name],
            listed.map((f) => f.path)))
        next = [...new Set(found)].filter((name) => !(name in files))
    }
    return files
}

const query = async (objects) =>
    (await api('/printer/objects/query', { objects })).status

// ---- Loading

// What Klipper is running with. Returns why it stopped, if it did.
async function readKlipper(info) {
    let names = []
    let loaded = {}
    try {
        const [list, status] = await Promise.all([api('/printer/objects/list'),
            query({ configfile: ['config'], print_stats: ['state'] })])
        names = list.objects
        loaded = status.configfile.config
        state.printing = isPrinting(status)
    } catch { /* Klipper isn't running, so work from the files alone */ }
    state.klippy = info.state
    state.loaded = loaded
    await findSensors(names)
    return ['error', 'shutdown'].includes(info.state)
        ? `${STOPPED}\n${info.state_message}` : ''
}

const isPrinting = (status) =>
    ['printing', 'paused'].includes(status.print_stats?.state)

// What the page is drawn from, apart from the groups and the live readings
const drawnFrom = () => JSON.stringify([state.files, state.fileText,
    state.loaded, Object.keys(state.objects), state.offered])

// Saving waits for this, so the two can't get in each other's way
let loading = Promise.resolve()
const load = () => loading = readEverything()

// Read it all again, and redraw the page if anything is different
async function readEverything() {
    const before = state.drawn && drawnFrom()
    const oldGroups = state.groups
    const info = await api('/printer/info')
        .catch((e) => ({ state: 'disconnected', state_message: e.message }))
    state.mainFile = info.config_file?.split('/').pop() ?? 'printer.cfg'
    const [stopped, files, fileText] = await Promise.all(
        [readKlipper(info), readAllFiles(), readFile(cfg.CONFIG_FILE)])
    const sameFile = fileText === state.fileText
    state.files = files
    state.fileText = fileText

    // Changes made on the page meanwhile are kept if they still fit the file
    let draft
    if (!state.dirty || !sameFile) {
        const groups = cfg.readGroups(cfg.parseConfig(fileText))
        // The page holds on to these objects, so replace them only if needed
        if (JSON.stringify(groups) !== JSON.stringify(state.groups))
            state.groups = groups
        state.current = Math.min(state.current, Math.max(0, state.groups.length - 1))
        draft = state.dirty ? 'outdated' : null
        state.dirty = false
        draft ??= restoreDraft()
    }
    state.needsRestart = restartNeeded()
    if (state.groups !== oldGroups || drawnFrom() !== before) render()
    if (stopped) say(stopped, 'error')
    else if (draft) tellDraft(draft)
    else if (!state.dirty && state.needsRestart && state.toldIncluded !== isIncluded())
        showNextStep(`${cfg.CONFIG_FILE} has changes Klipper is not using yet.`)
    await poll()
    keepPage()
}

// Klipper was restarted, so read again what it is using. Unsaved changes stay.
async function reload() {
    const waiting = state.needsRestart
    await load()
    if (state.klippy !== 'ready') return
    if (waiting && !state.needsRestart)
        say('Klipper restarted and is using your changes.')
    else if ($('message').textContent.startsWith(STOPPED)) say('')
}

// ---- Showing the page at once
//
// Mainsail opens this page anew every time you go to it. So keep what it was
// drawn from in the browser tab, draw that first, and then check for changes.

function keepPage() {
    if (!state.drawn) return
    const { klippy, printing, mainFile, loaded, files, fileText, offered, current,
        temps, objects, running } = state
    try {
        sessionStorage.setItem(PAGE, JSON.stringify({ klippy, printing, mainFile,
            loaded, files, fileText, offered, current, temps, objects, running }))
    } catch { /* Not allowed or no room, so the page takes a moment longer */ }
}

function showLastPage() {
    try {
        const last = JSON.parse(sessionStorage.getItem(PAGE))
        if (!last) return
        Object.assign(state, last)
        state.groups = cfg.readGroups(cfg.parseConfig(state.fileText))
        state.current = Math.min(state.current, Math.max(0, state.groups.length - 1))
        const draft = restoreDraft()
        if (draft === 'outdated') return
        render()
        if (draft) tellDraft(draft)
    } catch { /* Not usable, so wait for the printer */ }
}

async function findSensors(names) {
    const hidden = /^(temperature_host|temperature_combined|fan_curve) /
    const candidates = names.filter((name) => !hidden.test(name))
    const status = candidates.length ? await query(Object.fromEntries(
        candidates.map((name) => [name, ['temperature']]))).catch(() => ({})) : {}
    state.objects = {}
    state.temps = {}
    for (const name of candidates) {
        const temp = status[name]?.temperature
        // TMC drivers with a sensor report nothing while switched off
        if (typeof temp !== 'number' && !/^tmc(2240|2262|5262) /.test(name))
            continue
        const id = name.replace(/^temperature_sensor /, '')
        state.objects[id] = name
        state.temps[id] = temp ?? null
    }
    state.offered = {}
    const offer = (name, type, label) => {
        const exists = Object.values(state.loaded)
            .some((s) => s.sensor_type === type && (s.sensor_mcu ?? 'mcu') === 'mcu')
        if (exists || state.loaded[`temperature_sensor ${name}`]) return
        state.offered[name] = { label, options: { sensor_type: type } }
    }
    if (state.klippy !== 'ready') return
    offer('host_temp', 'temperature_host', 'Raspberry Pi or other host')
    const { mcu } = await query({ mcu: ['mcu_constants'] }).catch(() => ({}))
    // AVR and Linux "boards" have no temperature sensor Klipper can read
    if (!/^(at|linux|pru)/i.test(mcu?.mcu_constants?.MCU ?? 'at'))
        offer('mcu_temp', 'temperature_mcu', 'Printer board')
}

// Everything in the config files except the fan curves in fan_curve.cfg
function currentConfig() {
    const sections = {}
    const files = { ...state.files, [cfg.CONFIG_FILE]: state.fileText }
    for (const [name, text] of Object.entries(files)) {
        const found = cfg.parseConfig(text)
        if (name === cfg.CONFIG_FILE) {
            for (const section of Object.keys(found)) {
                if (section.startsWith('fan_curve ')) delete found[section]
            }
        }
        for (const [section, options] of Object.entries(found))
            sections[section] = { ...sections[section], ...options }
    }
    return sections
}

const tempLimits = () => cfg.readLimits(currentConfig())

// Curves can change while Klipper runs. Anything else needs a restart.
function restartNeeded() {
    const file = cfg.parseConfig(state.fileText)
    const settings = (sections) => Object.entries(sections)
        .filter(([name]) => /^fan_curve( |$)/.test(name)
            || name in file)
        .map(([name, { curve, ...rest }]) => name + JSON.stringify(
            Object.entries(rest).map(([k, v]) => [k, v.replace(/\s+/g, ' ')]).sort()))
        .sort().join()
    return settings({ ...currentConfig(), ...file }) !== settings(state.loaded)
}

async function poll() {
    const wanted = { print_stats: ['state'], webhooks: ['state'] }
    for (const object of Object.values(state.objects))
        wanted[object] = ['temperature']
    const sections = Object.keys(state.loaded)
        .filter((section) => section.startsWith('fan_curve '))
    for (const section of sections) wanted[section] = ['speed', 'rpm', 'stalled']
    try {
        const status = await query(wanted)
        state.klippy = status.webhooks?.state ?? 'disconnected'
        state.printing = isPrinting(status)
        for (const [id, object] of Object.entries(state.objects))
            state.temps[id] = status[object]?.temperature ?? null
        state.running = state.klippy !== 'ready' ? {}
            : Object.fromEntries(sections.map((section) =>
                [section, status[section] ?? {}]))
        warnStalled()
    } catch {
        state.klippy = 'disconnected'
        state.running = {}
    }
    refreshLive()
    const before = state.lastSeen
    state.lastSeen = state.klippy
    if (before && before !== state.klippy && ['ready', 'error'].includes(state.klippy))
        await reload().catch((e) => say(e.message, 'error'))
}

// Say so once each time a fan stalls, without covering another error
function warnStalled() {
    for (const [section, { stalled }] of Object.entries(state.running)) {
        if (stalled && !state.toldStalled[section]) {
            if (!$('popup').hidden && $('popup').className) return
            say(`${fanLabel(section)} should be spinning, but reads 0 RPM.`
                + ' Check the fan and its wiring.', 'error')
        }
        state.toldStalled[section] = stalled
    }
}

// The section Klipper is running a fan from. Found by its pin, because the
// names on the page can already be different.
function runningSection(fan) {
    const pin = cfg.pinId(fan.options.pin, state.loaded)
    return pin && Object.keys(state.running).find((section) =>
        cfg.pinId(state.loaded[section]?.pin ?? '', state.loaded) === pin)
}

// "fan_curve bay fan_2" as "Fan 2 in bay"
function fanLabel(section) {
    for (const group of state.groups) {
        const i = group.fans.findIndex((fan) => runningSection(fan) === section)
        if (i < 0) continue
        return group.fans.length > 1 || group.fans[i].options.name
            ? `${cfg.fanName(group, i)} in ${group.name}` : `The fan in ${group.name}`
    }
    return `[${section}]`
}

const isRunning = (group) => `fan_curve ${group.name}` in state.loaded

// ---- Saving

const isIncluded = () => cfg.CONFIG_FILE in state.files

// The file a section is in, for telling people where to look
const fileOf = (section) => Object.entries(
    { ...state.files, [cfg.CONFIG_FILE]: state.fileText })
    .find(([, text]) => cfg.sectionNames(text).includes(section))?.[0]
    ?? state.mainFile

function allProblems() {
    const config = currentConfig()
    return state.groups.map((group) => {
        const problems = cfg.groupProblems(group, state.groups, config, tempLimits(), fileOf)
        for (const section of [`fan_curve ${group.name}`, ...group.fans.map(
            (fan, i) => `heater_fan ${cfg.shownName(group, i)}`)]) {
            if (config[section])
                problems.push(`[${section}] in ${fileOf(section)} already has this name.`)
        }
        for (const sensor of group.sensors)
            if (sensor.startsWith('temperature_fan ') && !config[sensor])
                problems.push(`[${sensor}] is no longer in your config files.`
                    + ' Choose another sensor.')
        return problems
    })
}

// Sensors that were ticked but don't exist yet
function newSensors() {
    const existing = cfg.parseConfig(state.fileText)
    return Object.fromEntries(state.groups.flatMap((f) => f.sensors)
        .filter((name) => state.offered[name]
            && !(`temperature_sensor ${name}` in existing))
        .map((name) => [`temperature_sensor ${name}`, state.offered[name].options]))
}

async function save() {
    await loading.catch(() => {})
    if (!state.dirty) return
    state.files = await readAllFiles()
    const problems = allProblems()
    const bad = problems.findIndex((p) => p.length)
    if (bad >= 0) {
        state.current = bad
        say('Not saved yet. This needs fixing first:', 'error')
        state.showProblems = true
        render()
        return
    }
    const fileText = await readFile(cfg.CONFIG_FILE)
    if (fileText !== state.fileText)
        throw new Error(`${cfg.CONFIG_FILE} was changed somewhere else.`
            + ' Reload this page, then make your changes again.')

    const removed = cfg.readGroups(cfg.parseConfig(fileText)).map((f) => f.name)
        .filter((name) => !state.groups.some((f) => f.savedName === name))
    if (removed.length && !await confirmChanges(removed.map((name) =>
        `Remove the group ${name}. Its fans will no longer be controlled, so they`
        + ' should stay off.'))) return

    const newFile = cfg.updateFile(fileText, state.groups, newSensors())
    await writeFanFile(newFile)
    state.fileText = newFile
    if (isIncluded()) state.files[cfg.CONFIG_FILE] = newFile
    for (const group of state.groups) {
        group.savedName = group.name
        group.fans.forEach((fan, i) => { fan.saved = cfg.fanSection(group, i) })
    }
    state.dirty = false
    state.needsRestart = restartNeeded() || state.klippy !== 'ready'
    if (state.needsRestart) {
        render()
        showNextStep('Saved.')
        return
    }
    for (const group of state.groups) await applyCurve(group)
    render()
    say('Saved. The fans are using these curves now.')
}

function confirmChanges(changes) {
    const dialog = $('review')
    $('review-list').replaceChildren(...changes.map((c) => el('li', {}, c)))
    dialog.returnValue = 'cancel'
    dialog.showModal()
    return new Promise((resolve) => dialog.addEventListener('close',
        () => resolve(dialog.returnValue === 'save'), { once: true }))
}

const applyCurve = (group) => api('/printer/gcode/script', {
    script: `FAN_CURVE FAN=${group.name} CURVE="${
        group.curve.map(cfg.formatPoint).join(', ')}"`,
})

// ---- Unsaved changes inside Mainsail
//
// Mainsail closes this page without asking when you go to another one, so keep
// the changes in the browser tab until you come back.

function keepDraft() {
    if (!EMBEDDED) return
    const { groups, current, fileText } = state
    try {
        if (state.dirty)
            sessionStorage.setItem(DRAFT, JSON.stringify({ groups, current, fileText }))
        else sessionStorage.removeItem(DRAFT)
    } catch { /* The browser doesn't allow it, so there is nothing to keep */ }
}

// Returns 'restored', 'outdated' if the file has changed since, or nothing
function restoreDraft() {
    if (!EMBEDDED) return
    let draft
    try {
        // JSON has no NaN, which is what an empty number field holds
        draft = JSON.parse(sessionStorage.getItem(DRAFT),
            (key, value) => value === null && key !== '' ? NaN : value)
    } catch { /* Not allowed, or not readable */ }
    if (!draft) return
    if (draft.fileText !== state.fileText) return 'outdated'
    state.groups = draft.groups
    state.current = draft.current
    state.dirty = true
    return 'restored'
}

function tellDraft(result) {
    if (result === 'outdated') {
        say(`${cfg.CONFIG_FILE} was changed somewhere else, so your unsaved changes`
            + ' here were dropped.', 'stay')
        return
    }
    say('Your unsaved changes are back.')
    $('message').append(el('button', { onclick: run(() => {
        state.dirty = false
        keepDraft() // forgets it, so that load() doesn't bring it back
        say('')
        return load()
    }) }, 'Discard them'))
}

// ---- Page

function el(tag, props = {}, ...children) {
    const node = document.createElement(tag)
    for (const [key, value] of Object.entries(props)) {
        if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
        else if (key in node && key !== 'list') node[key] = value
        else node.setAttribute(key, value)
    }
    node.append(...children.flat().filter((c) => c != null))
    return node
}

// A box with a title bar. "extra" goes at the right end of the bar.
const panel = (name, symbol, title, extra, ...content) =>
    el('section', { className: `card ${name}` },
        el('div', { className: 'toolbar' }, icon(symbol), el('h2', {}, title), extra),
        ...content)

const iconButton = (symbol, label, onclick, props = {}) => el('button',
    { className: 'icon', title: label, 'aria-label': label, onclick, ...props },
    icon(symbol))

const addButton = (label, onclick) =>
    el('button', { onclick, className: 'add' }, icon('add'), label)

// "raspberry_pi" as "Raspberry Pi", the way Mainsail and Fluidd show it
const pretty = (name) => name.replace(/_/g, ' ')
    .replace(/(^|\s)\S/g, (letter) => letter.toUpperCase())

// Messages float over the page, so nothing moves when one appears. Errors and
// instructions ("stay") remain until closed, and others go away by themselves.
let hideTimer
function say(text, kind = '') {
    clearTimeout(hideTimer)
    state.showProblems = false
    $('problems').replaceChildren()
    $('message').replaceChildren(text)
    $('popup').className = kind
    $('popup').hidden = !text
    if (!text || kind) return
    const hide = () => {
        if ($('popup').matches(':hover')) hideTimer = setTimeout(hide, 1000)
        else say('')
    }
    hideTimer = setTimeout(hide, HIDE_MS)
}

// After a save: include the file if needed, then restart Klipper. This page
// doesn't do that itself, because Mainsail and Fluidd have a button for it.
function showNextStep(text) {
    state.toldIncluded = isIncluded()
    if (isIncluded()) {
        say(`${text} Restart Klipper ${state.printing ? 'after the print ' : ''}`
            + 'to apply the changes.', 'stay')
        return
    }
    say(`${text} Add this line to ${state.mainFile}, then restart Klipper:`, 'stay')
    $('message').append(el('code', {}, `[include ${cfg.CONFIG_FILE}]`))
}

// People edit printer.cfg in another tab, so look again when they come back
async function lookAgain() {
    if ($('review').open) return
    if (!state.dirty && state.needsRestart) return reload()
    state.files = await readAllFiles()
    recheck()
}

// Run a button's action, showing any error on the page
const run = (action) => async (event) => {
    const button = event.currentTarget
    button.disabled = true
    try {
        await action()
    } catch (e) {
        say(e.message, 'error')
    } finally {
        button.disabled = false
        refreshLive()
    }
}

function newGroup() {
    const taken = (name) => state.groups.some((f) => f.name === name)
    let i = 1
    while (taken(`group_${i}`)) i++
    state.groups.push(cfg.newGroup(`group_${i}`))
    state.current = state.groups.length - 1
    state.dirty = true
    say('')
    render()
}

function deleteGroup() {
    state.groups.splice(state.current, 1)
    state.current = Math.max(0, state.current - 1)
    state.dirty = true
    say('')
    render()
}

const withUnit = (input, unit) => el('label', { className: 'box' },
    input, el('span', { className: 'unit' }, unit))

// Type a new name in place of the button that shows it. "save" gets the name
// and returns the button's new text.
function rename(button, value, save) {
    let done = false
    const finish = (keep) => {
        if (done) return
        done = true
        const name = input.value.trim().replace(/\s+/g, '_')
        if (keep && name !== value) {
            button.textContent = save(name)
            state.dirty = true
        }
        input.replaceWith(button)
        recheck()
    }
    const fit = () => { input.style.width = `calc(${input.value.length + 1}ch + 24px)` }
    const input = el('input', {
        value, spellcheck: false, 'aria-label': 'Name', className: 'rename',
        oninput: fit,
        onblur: () => finish(true),
        onkeydown: (e) => {
            if (!['Enter', 'Escape'].includes(e.key)) return
            e.stopPropagation()
            finish(e.key === 'Enter')
            button.focus()
        },
    })
    fit()
    button.replaceWith(input)
    input.focus()
    input.select()
}

const renameGroup = (button, group) => rename(button, group.name, (name) => {
    if (name) group.name = name // a group can't be without one
    return group.name
})

// A fan without a name goes by its number
const renameFan = (button, group, i) => rename(button,
    cfg.fanName(group, i).replace(/\s/g, '_'), (name) => {
        cfg.setOption(group.fans[i], 'name', name)
        return cfg.fanName(group, i)
    })

function render() {
    state.drawn = true
    const group = state.groups[state.current]
    const tabs = el('nav', { className: 'tabs', 'aria-label': 'Fan groups' },
        state.groups.map((g, i) => el('button', {
            'aria-pressed': String(i === state.current),
            title: 'Double-click to rename',
            // Not "dblclick", because the first click can redraw the button
            onclick: (event) => {
                const again = lastTab.i === i
                    && event.timeStamp - lastTab.time < DOUBLE_CLICK_MS
                lastTab = again ? {} : { i, time: event.timeStamp }
                if (again) renameGroup(event.currentTarget, g)
                else if (i !== state.current) {
                    state.current = i
                    say('')
                    render()
                }
            },
            onkeydown: (event) => {
                if (event.key === 'F2') renameGroup(event.currentTarget, g)
            },
        }, g.name)),
        addButton('Add group', newGroup))
    const save_ = el('button',
        { id: 'save', className: 'primary', onclick: run(save) }, 'Save')
    if (!group) {
        $('bar').replaceChildren(tabs,
            el('div', { className: 'actions' }, save_))
        $('main').replaceChildren(...elsewhere(),
            panel('', 'fan', 'Fans', null,
                el('p', { className: 'body muted' },
                    'No fan groups yet. Click Add group above to get started.')))
        refreshLive = () => { showState(); save_.disabled = !state.dirty }
        recheck = refreshLive
        refreshLive()
        return
    }

    const limits = tempLimits()
    const nowTemp = el('span')
    const nowSpeed = el('span')
    const chartBox = el('div', { className: 'chart' })
    const table = el('tbody')
    const sensorList = el('div', { className: 'scroll' })

    const changed = () => {
        state.dirty = true
        check()
    }
    const check = () => {
        if (state.showProblems) {
            const problems = allProblems()[state.current]
            if (problems.length) $('problems').replaceChildren(
                ...problems.map((p) => el('li', {}, p)),
                ...pinNotices(group).map((n) => el('li', { className: 'notice' }, n)))
            else say('')
        }
        chart.update()
        refreshLive()
    }
    const chart = drawChart(chartBox, {
        group,
        limits,
        now: () => hottest(group),
        onChange: () => { drawTable(); changed() },
    })

    function drawTable() {
        table.replaceChildren(...group.curve.map((point, i) => el('tr', {},
            el('td', {}, number(point[0], `Point ${i + 1} temperature`,
                (v) => { point[0] = v },
                { min: limits[0], max: limits[1], step: 'any' }, '°C')),
            el('td', {}, number(+(point[1] * 100).toFixed(2), `Point ${i + 1} speed`,
                (v) => { point[1] = v / 100 }, { min: 0, max: 100, step: 'any' }, '%')),
            el('td', {}, iconButton('close', `Remove point ${i + 1}`,
                () => { group.curve.splice(i, 1); drawTable(); changed() },
                { disabled: group.curve.length === 1 })))))
    }
    function number(value, label, set, props, unit) {
        const input = el('input', {
            type: 'number', value, 'aria-label': label, ...props,
            oninput: (e) => { set(e.target.valueAsNumber); changed() },
            // Put points back in order once the value is finished
            onchange: () => {
                group.curve.sort((a, b) => a[0] - b[0])
                drawTable()
                changed()
            },
        })
        return withUnit(input, unit)
    }
    // Split the widest gap, or go past the end if there isn't one
    function addPoint() {
        const gap = (i) => group.curve[i][0] - group.curve[i - 1][0]
        let widest = 1
        for (let i = 2; i < group.curve.length; i++)
            if (gap(i) > gap(widest)) widest = i
        if (group.curve.length > 1 && gap(widest) >= 2) {
            const temp = Math.round(group.curve[widest - 1][0] + gap(widest) / 2)
            group.curve.splice(widest, 0,
                [temp, +cfg.speedAt(group.curve, temp).toFixed(2)])
        } else {
            const [temp, speed] = group.curve[group.curve.length - 1]
            group.curve.push([Math.min(temp + 5, limits[1]), speed])
        }
        drawTable()
        changed()
    }

    // The labels are the names of the settings in the config file
    const rpms = []
    const icons = []
    const fanBox = (fan, i) => {
        const { options } = fan
        const label = `Fan ${i + 1}`
        const text = (option, placeholder, title) => {
            const input = el('input', {
                value: options[option] ?? '', placeholder, spellcheck: false,
                'aria-label': `${label} ${option}`,
                oninput: () => {
                    cfg.setOption(fan, option, input.value.trim())
                    changed()
                },
                onchange: () => {
                    if (option === 'pin') takeOverSettings(fan)
                    showOptions()
                    check()
                },
            })
            return [option, input, title]
        }
        const pin = text('pin', 'e.g. PA8',
            'For a pin on another board, put its name first: toolhead:gpio5')
        pin[1].setAttribute('list', 'known-pins')
        const cycle = text('cycle_time', '0.01',
            'Seconds per PWM cycle. 4-pin fans use 0.00004 (25 kHz).')
        const tachometer = text('tachometer_pin', 'optional',
            "The fan's RPM wire, on 3-pin and 4-pin fans")
        const hardware = el('input', {
            type: 'checkbox', className: 'toggle',
            'aria-label': `${label} hardware_pwm`,
            onchange: () => {
                cfg.setOption(fan, 'hardware_pwm', hardware.checked ? 'True' : '')
                changed()
            },
        })
        // Settings can also come from the section that had the pin
        const showOptions = () => {
            for (const [option, input] of [pin, cycle, tachometer])
                input.value = options[option] ?? ''
            hardware.checked = cfg.isOn(options.hardware_pwm)
        }
        showOptions()
        icons[i] = fanIcon()
        rpms[i] = el('span', { className: 'rpm' })
        const field = ([option, input, title], unit) => el('label',
            { className: 'box', title }, el('span', { className: 'name-tag' }, option),
            input, unit && el('span', { className: 'unit' }, unit))
        return el('fieldset', {},
            el('div', { className: 'head' }, icons[i].node, el('h3', {}, el('button', {
                className: 'name', title: 'Double-click to rename',
                ondblclick: (e) => renameFan(e.currentTarget, group, i),
                onkeydown: (e) => {
                    if (e.key === 'F2') renameFan(e.currentTarget, group, i)
                },
            }, cfg.fanName(group, i))), rpms[i],
                group.fans.length > 1 ? iconButton('close', `Remove fan ${i + 1}`, () => {
                    group.fans.splice(i, 1)
                    state.dirty = true
                    render()
                }) : null),
            field(pin), field(cycle, 's'),
            el('label', { className: 'option',
                title: 'For 4-pin fans. Not every pin can do it.' },
                'hardware_pwm', hardware),
            field(tachometer))
    }
    const fanList = el('div', { className: 'scroll' }, group.fans.map(fanBox))
    const addFan = () => {
        group.fans.push(cfg.newFan())
        state.dirty = true
        render()
        const boxes = document.querySelectorAll('fieldset')
        boxes[boxes.length - 1].querySelector('input').focus()
    }

    const knownPins = el('datalist', { id: 'known-pins' },
        Object.entries(currentConfig())
            .filter(([name, s]) => cfg.isFan(name) && s.pin
                && !s.pin.includes('multi_pin'))
            .map(([name, s]) => el('option', { value: s.pin }, `now [${name}]`)))

    // A number with a slider below it, like the fans in Mainsail
    const setting = (label, unit, value, max, set) => {
        const use = (next) => {
            slider.value = Number.isFinite(next) ? next : 0
            slider.style.setProperty('--fill', `${slider.value / max * 100}%`)
            set(next)
        }
        const change = (next) => {
            input.value = Math.min(max, Math.max(0, next))
            use(input.valueAsNumber)
            changed()
        }
        const input = el('input', {
            type: 'number', min: 0, max, step: 'any', value, 'aria-label': label,
            oninput: () => { use(input.valueAsNumber); changed() },
        })
        const slider = el('input', {
            type: 'range', min: 0, max, step: 1, 'aria-label': `${label} slider`,
            oninput: () => change(slider.valueAsNumber),
        })
        const step = (by) => () => change((input.valueAsNumber || 0) + by)
        use(value)
        return el('div', { className: 'setting' },
            el('div', { className: 'top' }, label, withUnit(input, unit)),
            el('div', { className: 'slide' },
                iconButton('remove', `${label}: less`, step(-1)), slider,
                iconButton('add', `${label}: more`, step(1))))
    }

    const tryButton = el('button', {
        title: 'Try this curve without saving. It lasts until Klipper restarts.',
        onclick: run(async () => {
            await applyCurve(group)
            say(`${group.name} is using this curve until Klipper restarts. Save to keep it.`)
        }),
    }, 'Try')

    $('bar').replaceChildren(tabs, el('div', { className: 'actions' },
        el('button', { onclick: deleteGroup }, 'Delete group'), tryButton, save_))
    $('main').replaceChildren(...elsewhere(),
        el('div', { className: 'layout' },
            el('div', { className: 'column' },
                panel('fill', 'fan', 'Fans', addButton('Add fan', addFan),
                    fanList, knownPins),
                panel('fixed', 'tune', 'Fine tuning', null,
                    setting('Slowest fan speed', '%', +(group.minSpeed * 100).toFixed(2),
                        100, (v) => { group.minSpeed = v / 100 }),
                    setting('Cooling before slowing', '°C', group.hysteresis,
                        cfg.MAX_HYSTERESIS, (v) => { group.hysteresis = v }))),
            el('div', { className: 'column wide' },
                panel('fill', 'chart', 'Curve', null,
                    el('p', { className: 'muted body' },
                        'Drag points to move them. Click an empty spot to add one.'
                        + ' Double-click a point to delete it.'),
                    chartBox,
                    el('div', { className: 'stats' },
                        el('div', {}, el('b', {}, 'Hottest sensor'), nowTemp),
                        el('div', {}, el('b', {}, 'Fan speed'), nowSpeed)))),
            el('div', { className: 'column' },
                panel('fill', 'list', 'Points', addButton('Add point', addPoint),
                    el('div', { className: 'scroll' },
                        el('table', {}, el('thead', {}, el('tr', {},
                            el('th', {}, 'Temperature'), el('th', {}, 'Fan speed'),
                            el('th'))), table))),
                panel('sensors', 'thermometer', 'Sensors',
                    el('span', { className: 'muted small' }, 'Hottest sets the speed'),
                    sensorList))))

    const temps = {}
    const missing = group.sensors.filter((s) =>
        !(s in state.objects) && !state.offered[s])
    const sensorRow = (id, label) => {
        temps[id] = el('span', { className: 'temp' })
        return el('label', { className: 'sensor', title: id }, el('input', {
            type: 'checkbox', checked: group.sensors.includes(id),
            onchange: (e) => {
                group.sensors = group.sensors.filter((s) => s !== id)
                if (e.target.checked) group.sensors.push(id)
                changed()
            },
        }), icon('thermometer'), el('span', { className: 'label' }, label), temps[id])
    }
    sensorList.replaceChildren(
        ...Object.keys(state.objects).map((id) => sensorRow(id, pretty(id))),
        ...missing.map((id) => sensorRow(id, pretty(id))),
        ...Object.entries(state.offered).map(([id, { label }]) =>
            sensorRow(id, `${label} (will be added)`)))

    refreshLive = () => {
        showState()
        for (const [id, node] of Object.entries(temps)) {
            const temp = state.temps[id]
            node.textContent = typeof temp === 'number' ? `${temp.toFixed(1)}°C`
                : id in state.objects ? 'off' : ''
        }
        const temp = hottest(group)
        const running = group.fans.map((fan) =>
            state.running[runningSection(fan)] ?? {})
        running.forEach(({ rpm, stalled }, i) => {
            icons[i].update(running[i])
            rpms[i].textContent = rpm == null ? ''
                : stalled ? 'Not spinning!' : `${Math.round(rpm)} RPM`
            rpms[i].classList.toggle('stalled', Boolean(stalled))
        })
        const { speed } = running[0]
        nowTemp.textContent = temp == null ? '--' : `${temp.toFixed(1)}°C`
        nowSpeed.textContent = speed == null ? '--' : `${Math.round(speed * 100)} %`
        chart.update()
        const broken = allProblems()[state.current]?.length > 0
        save_.disabled = !state.dirty
        tryButton.disabled = broken || !isRunning(group) || state.klippy !== 'ready'
    }
    recheck = check
    drawTable()
    check()
}

function showState() {
    keepDraft()
    $('printer-state').textContent = state.printing ? 'Printing'
        : state.klippy === 'ready' ? '' : `Klipper is not running (${state.klippy})`
}

function hottest(group) {
    const temps = group.sensors.map((s) => state.temps[s])
        .filter((t) => typeof t === 'number')
    return temps.length ? Math.max(...temps) : null
}

// The section elsewhere that has a fan's pin, if it is a fan too
function pinOwner(fan, config) {
    const owner = cfg.usedPins(config)[cfg.pinId(fan.options.pin, config)]
    return owner && cfg.isFan(owner) ? owner : null
}

// Copy settings such as kick_start_time from the section a pin belongs to
function takeOverSettings(fan) {
    const config = currentConfig()
    const owner = pinOwner(fan, config)
    if (!owner) return
    for (const [option, value] of Object.entries(cfg.keptOptions(config[owner])))
        fan.options[option] ??= value
}

function pinNotices(group) {
    const config = currentConfig()
    return group.fans.flatMap((fan) => {
        const owner = pinOwner(fan, config)
        const users = owner ? cfg.mentions(owner, config) : []
        return users.length ? [`Also check ${
            users.map((u) => `[${u}]`).join(', ')}, which mentions it.`] : []
    })
}

// Fan curves in other files are the user's own, so only point them out
function elsewhere() {
    return Object.keys(currentConfig())
        .filter((name) => name.startsWith('fan_curve '))
        .map((name) => el('p', { className: 'notice' },
            `[${name}] is in ${fileOf(name)}. Move it to ${cfg.CONFIG_FILE} to`
            + ' change it here.'))
}

$('title').prepend(icon('chart'))
$('close').append(icon('close'))
$('close').addEventListener('click', () => say(''))
window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') say('')
})
window.addEventListener('focus', () => {
    useColors(api)
    lookAgain().catch(() => {})
})
window.addEventListener('pagehide', keepPage)
window.addEventListener('beforeunload', (e) => {
    if (state.dirty) e.preventDefault()
})
showLastPage()
const slow = setTimeout(() => {
    if (!state.drawn) $('printer-state').textContent = 'Connecting…'
}, SLOW_MS)
const colors = useColors(api)
// The very first time, wait for the colors so that they don't change in view
const ready = document.documentElement.dataset.mode ? load() : colors.then(load)
ready.catch((e) => {
    clearTimeout(slow)
    $('printer-state').textContent = 'Not connected.'
    say(e.message, 'error')
})
// Leave the printer alone while nobody is looking
setInterval(() => { if (!document.hidden) poll() }, POLL_MS)
document.addEventListener('visibilitychange', () => {
    if (document.hidden || !state.drawn) return
    if (state.dirty && state.needsRestart) reload().catch(() => {})
    else poll()
})
