// Reading, checking and writing Klipper config. No page or network code here,
// so tests/gui_test.html can check it on its own.
//
// This file may be distributed under the terms of the GNU GPLv3 license.

export const CONFIG_FILE = 'fan_curve.cfg'

// Goes above everything the editor adds. It looks like Klipper's SAVE_CONFIG
// block but must not start with "#*#": if that were copied into printer.cfg,
// Klipper would take its own saved settings there to be corrupted.
export const MARKER = [
    '#~# <-------------------- FAN CURVE EDITOR -------------------->',
    '#~# DO NOT EDIT THIS BLOCK OR BELOW. The contents are auto-generated.',
    '#~# Use the fan curve editor to change these groups.',
    '#~#',
]

const DEFAULTS = { min_speed: 0.2, hysteresis: 2 }
// The same as fan_curve.py. Quiet while the electronics are cool, and at full
// speed well before a Raspberry Pi slows itself down at 80 C.
export const DEFAULT_CURVE = [[40, 0.3], [50, 0.45], [60, 0.7], [70, 1]]
export const DEFAULT_LIMITS = [0, 150]
export const MAX_HYSTERESIS = 20

// Sections whose fan could be moved to a fan curve
const FAN_SECTIONS = ['heater_fan', 'controller_fan', 'temperature_fan',
    'fan_generic', 'fan_curve']
// Settings worth copying from such a section
const FAN_OPTIONS = ['max_power', 'kick_start_time', 'cycle_time',
    'hardware_pwm', 'enable_pin', 'tachometer_pin', 'tachometer_ppr',
    'tachometer_poll_interval']

const round = (value, digits) => Number(value.toFixed(digits))
export const isName = (name) => /^[A-Za-z0-9_-]+$/.test(name)

// ---- Curves

export function parseCurve(text) {
    const points = text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean)
        .map((item) => {
            const [temp, speed = ''] = item.split(':').map((s) => s.trim())
            const value = speed.endsWith('%')
                ? Number(speed.slice(0, -1)) / 100 : Number(speed)
            return [Number(temp), value]
        })
    if (!points.length || points.flat().some((n) => !Number.isFinite(n)))
        throw new Error(`Can't read the curve "${text}"`)
    return points.sort((a, b) => a[0] - b[0])
}

export const formatPoint = ([temp, speed]) =>
    `${round(temp, 2)}: ${round(speed * 100, 2)}%`

export function curveProblems(points, minSpeed, limits = DEFAULT_LIMITS) {
    const problems = []
    if (!points.length) problems.push('Add at least one point.')
    const sorted = [...points].sort((a, b) => a[0] - b[0])
    sorted.forEach(([temp, speed], i) => {
        if (!Number.isFinite(temp) || !Number.isFinite(speed)) {
            problems.push('Every point needs a temperature and a speed.')
            return
        }
        const label = `${temp}°C`
        if (temp < limits[0] || temp > limits[1])
            problems.push(`${label} is out of range. Use ${limits[0]} to`
                + ` ${limits[1]}°C.`)
        if (speed < 0 || speed > 1)
            problems.push(`The speed at ${label} must be 0 to 100%.`)
        else if (speed > 0 && speed < minSpeed)
            problems.push(`The speed at ${label} must be 0%, or at least the`
                + ` slowest speed (${round(minSpeed * 100, 1)}%).`)
        const next = sorted[i + 1]
        if (next && next[0] === temp)
            problems.push(`There are two points at ${label}.`)
        else if (next && next[1] < speed)
            problems.push(`The fans would slow down between ${label} and`
                + ` ${next[0]}°C.`)
    })
    return [...new Set(problems)]
}

// The temperatures a point may use, which [fan_curve] can change
export function readLimits({ fan_curve: options = {} }) {
    const low = parseFloat(options.min_temp ?? DEFAULT_LIMITS[0])
    const high = parseFloat(options.max_temp
        ?? Math.max(low + 1, DEFAULT_LIMITS[1]))
    return low < high ? [low, high] : DEFAULT_LIMITS
}

export function speedAt(points, temp) {
    if (temp <= points[0][0]) return points[0][1]
    for (let i = 1; i < points.length; i++) {
        const [t1, s1] = points[i - 1]
        const [t2, s2] = points[i]
        if (temp <= t2) return s1 + (s2 - s1) * (temp - t1) / (t2 - t1)
    }
    return points[points.length - 1][1]
}

// ---- Config text

// Returns { section: { option: value } }, like Klipper's own raw config
export function parseConfig(text) {
    const sections = {}
    let section = null
    let option = null
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/[#;].*$/, '').trimEnd()
        if (!line.trim()) continue
        const header = line.match(/^\[([^\]]+)\]/)
        if (header) {
            section = sections[header[1].trim()] ??= {}
            option = null
        } else if (/^\s/.test(line)) {
            if (section && option) section[option] += '\n' + line.trim()
        } else if (section) {
            const parts = line.match(/^([^:=]+?)\s*[:=]\s*(.*)$/)
            if (!parts) continue
            option = parts[1].toLowerCase()
            section[option] = parts[2]
        }
    }
    return sections
}

const splitList = (text = '') =>
    text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean)

const sensorNames = (text) => splitList(text)
    .map((s) => s.replace(/^temperature_sensor\s+/, ''))

// Settings that belong to the whole group. All others are the fan's own.
const GROUP_OPTIONS = ['sensors', 'curve', 'min_speed', 'hysteresis']
// The order in which a fan's settings are written
const FAN_ORDER = ['name', 'pin', 'cycle_time', 'hardware_pwm', 'tachometer_pin']

export const newFan = () => ({ options: { pin: '' } })

export const newGroup = (name) => ({
    name, fans: [newFan()], sensors: [],
    curve: DEFAULT_CURVE.map((p) => [...p]),
    minSpeed: DEFAULTS.min_speed, hysteresis: DEFAULTS.hysteresis,
})

// [fan_curve bay] is a group with its first fan, and [fan_curve bay fan_2]
// is another fan in it. "saved" is the section a fan was read from.
export function readGroups(sections) {
    const found = Object.keys(sections)
        .filter((section) => section.startsWith('fan_curve '))
        .map((section) => ({ section, words: section.split(/\s+/).slice(1) }))
    return found.filter(({ words }) => words.length === 1)
        .map(({ section, words: [name] }) => {
            const options = sections[section]
            const own = Object.fromEntries(Object.entries(options)
                .filter(([option]) => !GROUP_OPTIONS.includes(option)))
            return {
                name,
                savedName: name,
                fans: [{ saved: section, options: { pin: '', ...own } },
                    ...found.filter((f) => f.words.length > 1 && f.words[0] === name)
                        .map((f) => ({ saved: f.section,
                            options: { pin: '', ...sections[f.section] } }))],
                sensors: sensorNames(options.sensors),
                curve: options.curve ? parseCurve(options.curve)
                    : DEFAULT_CURVE.map((p) => [...p]),
                minSpeed: Number(options.min_speed ?? DEFAULTS.min_speed),
                hysteresis: Number(options.hysteresis ?? DEFAULTS.hysteresis),
            }
        })
}

// The section a fan is saved in. Names written by hand are kept.
export function fanSection(group, i) {
    const own = group.fans[i].saved?.split(/\s+/)[2]
    const name = own && !/^fan_\d+$/.test(own) ? own : `fan_${i + 1}`
    return `fan_curve ${group.name}${i ? ` ${name}` : ''}`
}

// What a fan is called on the page
export const fanName = (group, i) => group.fans[i].options.name
    || (i && !/ fan_\d+$/.test(fanSection(group, i))
        ? fanSection(group, i).split(' ')[2] : `Fan ${i + 1}`)

// What Klipper calls it, which Mainsail and Fluidd show
export const shownName = (group, i) => (group.fans[i].options.name
    || fanSection(group, i).slice('fan_curve '.length)).replace(/\s/g, '_')

// ---- Writing groups into the config file

const fanOptions = ({ options }) => ({
    ...Object.fromEntries(FAN_ORDER.filter((option) => option in options)
        .map((option) => [option, options[option]])),
    ...options,
})

const groupOptions = (group) => ({
    ...fanOptions(group.fans[0]),
    sensors: group.sensors.join(', '),
    curve: '\n' + [...group.curve].sort((a, b) => a[0] - b[0])
        .map(formatPoint).join('\n'),
    min_speed: `${round(group.minSpeed, 4)}`,
    hysteresis: `${round(group.hysteresis, 2)}`,
})

// Whether two ways of writing a setting mean the same
function sameValue(option, a, b) {
    const plain = {
        curve: (v) => parseCurve(v).map(formatPoint).join(),
        sensors: (v) => sensorNames(v).join(),
        min_speed: Number,
        hysteresis: Number,
    }[option] ?? ((v) => v.trim().replace(/\s+/g, ' '))
    try {
        return plain(a) === plain(b)
    } catch {
        return false
    }
}

const writeOption = (option, value, comment = '') => {
    const [first, ...rest] = value.split('\n')
    return [`${option}: ${first}`.trimEnd() + comment, ...rest.map((v) => `  ${v}`)]
}

function writeSection(name, options) {
    return [`[${name}]`, ...Object.entries(options)
        .filter(([option, value]) => !(option in DEFAULTS
            && Number(value) === DEFAULTS[option]))
        .flatMap(([option, value]) => writeOption(option, value))]
}

// Split a file into sections. "after" holds the blank lines and comments that
// follow a section, because they usually describe the next one.
function splitSections(text) {
    const blocks = [{ name: null, lines: [], after: [] }]
    for (const line of text.split(/\r?\n/)) {
        const name = sectionHeader(line)
        if (name) blocks.push({ name, lines: [], after: [] })
        const block = blocks[blocks.length - 1]
        if (block.name && line.trim() && !line.startsWith('#')) {
            block.lines.push(...block.after, line)
            block.after = []
        } else block.after.push(line)
    }
    return blocks
}

// Change a section's options, leaving lines that already say the right thing
function updateSection(lines, options) {
    const result = [lines[0]]
    const missing = { ...options }
    let i = 1
    while (i < lines.length) {
        let end = i + 1
        const option = lines[i].match(/^([^\s#:=][^:=]*?)\s*[:=]/)?.[1].toLowerCase()
        if (option) {
            // Indented lines continue it, even past blank lines and comments
            for (let j = end; j < lines.length && /^(\s|#|$)/.test(lines[j]); j++)
                if (/^\s+\S/.test(lines[j])) end = j + 1
        }
        const old = lines.slice(i, end)
        i = end
        if (!option) {
            result.push(...old)
            continue
        }
        if (!(option in options)) continue
        delete missing[option]
        const value = Object.values(parseConfig(['[x]', ...old].join('\n')))[0][option]
        if (sameValue(option, value, options[option])) result.push(...old)
        else result.push(...writeOption(option, options[option],
            old[0].match(/\s+#.*$/)?.[0]))
    }
    result.push(...writeSection('', missing).slice(1))
    return result
}

// Put the groups into the file's text. Sections and comments that aren't about
// them stay as they are. "sensors" are temperature sensors to add.
export function updateFile(text, groups, sensors = {}) {
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    const blocks = splitSections(text)
    const saved = Object.fromEntries(blocks
        .filter((b) => b.name?.startsWith('fan_curve ')).map((b) => [b.name, b]))
    const remove = (block) => {
        block.lines = []
        // Don't leave a double gap behind
        if (!block.after[0]?.trim()) block.after.shift()
    }
    const add = (name, options, previous) => {
        const block = { name, lines: writeSection(name, options), after: [''] }
        if (previous) {
            // Comments right below the previous section belong to it, and those
            // after a blank line to the section that comes next
            const gap = previous.after.findIndex((line) => !line.trim())
            block.after = gap < 0 ? [''] : previous.after.slice(gap)
            previous.after = [...gap < 0 ? previous.after
                : previous.after.slice(0, gap), '']
            blocks.splice(blocks.indexOf(previous) + 1, 0, block)
            return block
        }
        const last = blocks[blocks.length - 1]
        while (last.after.length && !last.after[last.after.length - 1].trim())
            last.after.pop()
        if (blocks.some((b) => b.lines.length || b.after.length)) last.after.push('')
        if (!blocks.some((b) => b.after.includes(MARKER[0])))
            last.after.push(...MARKER, '')
        blocks.push(block)
        return block
    }
    const update = (block, name, options) => {
        block.lines = updateSection(block.lines, options)
        if (block.name !== name)
            block.lines[0] = block.lines[0].replace(/^\[[^\]]+\]/, `[${name}]`)
        block.name = name
        return block
    }

    // The first fan always goes in the group's own section
    const target = (group, i) =>
        saved[i ? group.fans[i].saved : `fan_curve ${group.savedName}`]
    const kept = new Set(groups.flatMap((group) =>
        group.fans.map((fan, i) => target(group, i))))
    Object.values(saved).filter((block) => !kept.has(block)).forEach(remove)
    for (const [name, options] of Object.entries(sensors)) add(name, options)
    for (const group of groups) {
        let previous
        group.fans.forEach((fan, i) => {
            const name = fanSection(group, i)
            const options = i ? fanOptions(fan) : groupOptions(group)
            const block = target(group, i)
            previous = block ? update(block, name, options)
                : add(name, options, previous)
        })
    }
    const lines = blocks.flatMap((b) => [...b.lines, ...b.after])
    // With nothing left below it, the marker would only get in the way
    const marker = lines.indexOf(MARKER[0])
    if (marker >= 0 && lines.slice(marker)
        .every((line) => !line.trim() || MARKER.includes(line)))
        lines.length = marker
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
    return lines.join(eol) + eol
}

// ---- Pins

// Give each way of writing a pin the same form, such as "mcu:PA8"
export function pinId(pin, sections) {
    let text = pin.replace(/[\s!^~]/g, '')
    if (!text) return ''
    if (!text.includes(':')) text = `mcu:${text}`
    const [chip, name] = [text.slice(0, text.indexOf(':')),
        text.slice(text.indexOf(':') + 1)]
    for (const [section, options] of Object.entries(sections)) {
        if (!/^board_pins(\s|$)/.test(section)) continue
        if (!(options.mcu ? splitList(options.mcu) : ['mcu']).includes(chip))
            continue
        for (const [option, value] of Object.entries(options)) {
            if (!option.startsWith('aliases')) continue
            for (const pair of splitList(value)) {
                const [alias, target] = pair.split('=').map((s) => s.trim())
                if (alias === name && target && !target.startsWith('<'))
                    return `${chip}:${target}`
            }
        }
    }
    return `${chip}:${name}`
}

export const isPin = (pin) =>
    /^[!^~\s]*([A-Za-z0-9_]+:\s*)?[A-Za-z0-9_./]+$/.test(pin)

// Returns { pin id: section name } for every pin Klipper has in use, except
// those the user allows to be shared
export function usedPins(sections) {
    const used = {}
    for (const [section, options] of Object.entries(sections)) {
        if (section.startsWith('board_pins')) continue
        for (const [option, value] of Object.entries(options)) {
            if (!/(^|_)pins?$/.test(option)) continue
            for (const pin of splitList(value)) {
                const owner = section.startsWith('multi_pin ')
                    ? multiPinOwner(section, sections) : section
                used[pinId(pin, sections)] ??= owner
            }
        }
    }
    for (const pin of splitList(sections.duplicate_pin_override?.pins ?? ''))
        delete used[pinId(pin, sections)]
    return used
}

function multiPinOwner(section, sections) {
    const name = section.slice('multi_pin '.length).trim()
    const owner = Object.entries(sections).find(([, options]) =>
        Object.values(options).some((v) =>
            v.replace(/[\s!]/g, '') === `multi_pin:${name}`))
    return owner ? owner[0] : section
}

export const isFan = (section) =>
    FAN_SECTIONS.includes(section.split(/\s+/)[0]) && /\s/.test(section)

// Settings to copy from the section that has the fan now
export function keptOptions(options = {}) {
    return Object.fromEntries(Object.entries(options)
        .filter(([option]) => FAN_OPTIONS.includes(option)))
}

// Macros and other sections that mention a section by its short name
export function mentions(section, sections) {
    const name = section.split(/\s+/).slice(1).join(' ')
    const word = new RegExp(`(^|[^A-Za-z0-9_])${
        name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9_])`, 'i')
    return Object.entries(sections)
        .filter(([other, options]) => other !== section
            && Object.values(options).some((v) => word.test(v)))
        .map(([other]) => other)
}

// ---- Fan settings

export const isOn = (value) => /^(true|yes|on|1)$/i.test(value ?? '')

export function setOption(fan, option, value) {
    if (option === 'tachometer_pin' && /^[^\^~!]/.test(value))
        value = `^${value}` // the RPM wire needs a pull-up
    if (value || option === 'pin') fan.options[option] = value
    else delete fan.options[option]
}

// ---- Checking a group before it is saved

// Below this, Klipper can't switch a pin fast enough by itself
const SHORTEST_SOFTWARE_CYCLE = 0.0005

// "fileOf" gives the file a section is in
export function groupProblems(group, groups, sections, limits,
    fileOf = () => 'printer.cfg') {
    const problems = []
    if (!isName(group.name))
        problems.push('The group name can only use letters, numbers, - and _.')
    else if (groups.some((g) => g !== group
        && g.name.toLowerCase() === group.name.toLowerCase()))
        problems.push('Another group already has this name.')

    const names = (g) => g.fans.map((fan, i) => shownName(g, i).toLowerCase())
    const taken = groups.filter((g) => g !== group).flatMap(names)
    names(group).forEach((name, i, own) => {
        if (taken.includes(name) || own.indexOf(name) !== i)
            problems.push(`Another fan is already called ${shownName(group, i)}.`)
    })

    const pinsOf = (g) => g.fans.flatMap(({ options }) =>
        [options.pin, options.tachometer_pin].filter((p) => p != null))
    const id = (pin) => pinId(pin, sections)
    const others = groups.filter((g) => g !== group).flatMap(pinsOf).map(id)
    const pins = pinsOf(group).filter((p) => p.trim())
    const ids = pins.map(id)
    const used = usedPins(sections)
    group.fans.forEach(({ options }, i) => {
        const which = group.fans.length > 1 ? ` for ${fanName(group, i)}` : ''
        if (options.name && !isName(options.name))
            problems.push(`The fan name "${options.name}" can only use letters,`
                + ' numbers, - and _.')
        if (!options.pin.trim()) problems.push(`Enter a pin${which}.`)
        if (options.tachometer_pin?.includes('!'))
            problems.push(`The tachometer_pin${which} can't have a "!".`)
        if (!options.cycle_time) return
        const cycle = Number(options.cycle_time)
        if (!(cycle > 0)) problems.push(`The cycle_time${which} must be a number`
            + ' above 0, in seconds.')
        else if (cycle < SHORTEST_SOFTWARE_CYCLE && !isOn(options.hardware_pwm))
            problems.push(`A cycle_time of ${options.cycle_time}${which} needs`
                + ' hardware_pwm.')
    })
    pins.forEach((pin, i) => {
        const owner = used[ids[i]]
        if (!isPin(pin)) problems.push(`"${pin}" doesn't look like a pin.`)
        else if (ids.indexOf(ids[i]) !== i || others.includes(ids[i]))
            problems.push(`${pin} is used twice.`)
        // One message is enough for two pins of the same section
        else if (owner && ids.findIndex((other) => used[other] === owner) === i) {
            let text = `${pin} is already used by [${owner}] in ${fileOf(owner)}.`
            if (isFan(owner))
                text += ' To use it here, delete that section or put # before its lines.'
            if (owner.startsWith('heater_fan '))
                text += " Don't do that if it cools your hotend."
            problems.push(text)
        }
    })
    if (!group.sensors.length) problems.push('Choose at least one sensor.')
    if (!(group.minSpeed >= 0 && group.minSpeed <= 1))
        problems.push('The slowest speed must be 0 to 100%.')
    if (!(group.hysteresis >= 0 && group.hysteresis <= MAX_HYSTERESIS))
        problems.push('The cooling needed before they slow down must be'
            + ` 0 to ${MAX_HYSTERESIS}°C.`)
    return [...new Set(problems), ...curveProblems(group.curve, group.minSpeed, limits)]
}

// ---- Files

const AUTOSAVE = '#*# <'
const sectionHeader = (line) => line.match(/^\[([^\]]+)\]/)?.[1].trim()

// Section names in the part of a file that people edit
export function sectionNames(text) {
    return text.split(AUTOSAVE)[0].split('\n').map(sectionHeader).filter(Boolean)
}

// Files named by [include] lines, as paths from the config folder.
// "allFiles" is needed for wildcards such as [include macros/*.cfg].
export function includedFiles(path, text, allFiles) {
    const folder = path.includes('/') ? path.replace(/[^/]*$/, '') : ''
    return sectionNames(text).filter((s) => s.startsWith('include '))
        .flatMap((s) => {
            const target = (folder + s.slice('include '.length).trim())
                .replace(/(^|\/)(\.\/)+/g, '$1')
            if (!/[*?]/.test(target)) return [target]
            const pattern = new RegExp('^' + target
                .replace(/[.+^${}()|[\]\\]/g, '\\$&')
                .replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]') + '$')
            return allFiles.filter((f) => pattern.test(f))
        })
}
