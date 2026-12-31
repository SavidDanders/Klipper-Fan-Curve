// The draggable curve. Points are [temperature, speed 0-1], kept in order.
//
// This file may be distributed under the terms of the GNU GPLv3 license.
import { speedAt } from './config.js'

const SVG = 'http://www.w3.org/2000/svg'
const DOUBLE_CLICK_MS = 400
const DRAG_START_PX = 4
const PAD = { left: 40, right: 16, top: 24, bottom: 50 }

const clamp = (value, low, high) => Math.min(high, Math.max(low, value))
const percent = (speed) => `${Math.round(speed * 100)}%`

function shape(tag, attributes = {}, text) {
    const node = document.createElementNS(SVG, tag)
    for (const [key, value] of Object.entries(attributes))
        node.setAttribute(key, value)
    if (text != null) node.textContent = text
    return node
}

export function drawChart(box, { group, limits, now, onChange }) {
    const svg = shape('svg', { role: 'group', 'aria-label': 'Fan curve' })
    const back = shape('g')
    const points = shape('g')
    const hover = shape('line', { class: 'hover', visibility: 'hidden' })
    const readout = document.createElement('div')
    readout.className = 'readout'
    readout.hidden = true
    svg.append(back, hover, points)
    box.append(svg, readout)

    let width = 600
    let height = 300
    let range = [20, 90]
    let dragging = null
    let grab = null // where the drag began, and how far that is from the point
    let lastClick = {}

    const x = (temp) => PAD.left + (temp - range[0]) / (range[1] - range[0])
        * (width - PAD.left - PAD.right)
    const y = (speed) => height - PAD.bottom
        - speed * (height - PAD.top - PAD.bottom)
    const fromEvent = (event) => {
        const rect = svg.getBoundingClientRect()
        const across = (event.clientX - rect.left - PAD.left)
            / (width - PAD.left - PAD.right)
        const up = (height - PAD.bottom - (event.clientY - rect.top))
            / (height - PAD.top - PAD.bottom)
        return [range[0] + across * (range[1] - range[0]), up]
    }

    // Keep a point between its neighbours, so the curve always goes up
    function place(i, temp, speed) {
        const before = group.curve[i - 1]
        const after = group.curve[i + 1]
        temp = clamp(Math.round(temp), before ? before[0] + 1 : range[0],
            after ? after[0] - 1 : range[1])
        speed = clamp(Math.round(speed * 100) / 100, 0, 1)
        // A fan is either off or at least at its slowest speed
        if (speed < group.minSpeed) speed = speed < group.minSpeed / 2 ? 0 : group.minSpeed
        speed = clamp(speed, before ? before[1] : 0, after ? after[1] : 1)
        group.curve[i] = [temp, speed]
    }

    function showReadout(temp, speed) {
        readout.hidden = false
        readout.textContent = `${Math.round(temp)}°C: ${percent(speed)}`
        readout.style.left = `${clamp(x(temp), 60, width - 60)}px`
    }
    function hideReadout() {
        readout.hidden = true
        hover.setAttribute('visibility', 'hidden')
    }

    function update() {
        const valid = group.curve.filter((p) => p.every(Number.isFinite)
            && p[0] >= limits[0] && p[0] <= limits[1])
            .sort((a, b) => a[0] - b[0])
        if (dragging == null) {
            const temps = valid.map((p) => p[0])
            if (now() != null) temps.push(now())
            // Leave room to drag the outer points further, within the limits
            const tens = (temp, rounding) =>
                clamp(rounding(temp / 10) * 10, ...limits)
            range = [tens(Math.min(20, ...temps.map((t) => t - 2)), Math.floor),
                tens(Math.max(90, ...temps.map((t) => t + 2)), Math.ceil)]
        }
        svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
        back.replaceChildren()
        const line = (x1, y1, x2, y2, name) =>
            back.append(shape('line', { x1, y1, x2, y2, class: name }))
        for (let speed = 0; speed <= 1; speed += 0.25) {
            line(PAD.left, y(speed), width - PAD.right, y(speed),
                speed ? 'grid' : 'axis')
            back.append(shape('text', { x: PAD.left - 8, y: y(speed) + 4,
                'text-anchor': 'end' }, `${speed * 100}`))
        }
        for (const edge of [PAD.left, width - PAD.right])
            line(edge, PAD.top, edge, y(0), edge === PAD.left ? 'axis' : 'grid')
        back.append(shape('text', { x: PAD.left, y: PAD.top - 9 }, 'Fan speed [%]'))
        const roomFor = (width - PAD.left - PAD.right) / 45
        let step = 10
        for (let i = 0; (range[1] - range[0]) / step > roomFor; i++)
            step *= [2, 2.5, 2][i % 3] // 10, 20, 50, 100, 200...
        for (let temp = Math.ceil(range[0] / step) * step; temp <= range[1]; temp += step) {
            if (temp > range[0] && temp < range[1])
                line(x(temp), PAD.top, x(temp), y(0), 'grid')
            back.append(shape('text', { x: x(temp), y: height - PAD.bottom + 18,
                'text-anchor': 'middle' }, `${temp}`))
        }
        back.append(shape('text', { x: (PAD.left + width - PAD.right) / 2,
            y: height - 14, 'text-anchor': 'middle' }, 'Temperature [°C]'))
        if (!valid.length) {
            points.replaceChildren()
            return
        }
        const path = [[range[0], valid[0][1]], ...valid,
            [range[1], valid[valid.length - 1][1]]]
        back.append(shape('path', { class: 'curve',
            d: 'M' + path.map(([t, s]) => `${x(t)},${y(s)}`).join('L') }))
        const temp = now()
        if (temp != null && temp >= range[0] && temp <= range[1]) {
            line(x(temp), PAD.top, x(temp), y(0), 'now')
            const nearEdge = x(temp) > width - 70
            back.append(shape('text', { class: 'now-label', y: y(0) - 8,
                x: x(temp) + (nearEdge ? -6 : 6),
                'text-anchor': nearEdge ? 'end' : 'start' }, 'Now'))
        }
        drawPoints()
    }

    // Reuse the circles, so a point keeps focus while it moves
    function drawPoints() {
        while (points.children.length > group.curve.length) points.lastChild.remove()
        while (points.children.length < group.curve.length)
            points.append(makePoint(points.children.length))
        group.curve.forEach(([temp, speed], i) => {
            const node = points.children[i]
            const ok = temp >= range[0] && temp <= range[1]
                && Number.isFinite(speed)
            node.setAttribute('visibility', ok ? 'visible' : 'hidden')
            if (!ok) return
            node.setAttribute('transform',
                `translate(${x(temp)} ${y(clamp(speed, 0, 1))})`)
            node.setAttribute('aria-label', `Point ${i + 1}: ${temp}°C, ${
                percent(speed)}. Arrow keys move it, Delete removes it.`)
        })
    }

    function removePoint(i) {
        if (group.curve.length === 1) return
        group.curve.splice(i, 1)
        hideReadout()
        onChange()
    }

    function makePoint(i) {
        const node = shape('g', { class: 'point', tabindex: 0, role: 'button' })
        node.append(shape('circle', { r: 16, class: 'hit' }),
            shape('circle', { r: 6, class: 'dot' }))
        node.addEventListener('pointerdown', (event) => {
            if (event.button) return
            event.preventDefault()
            node.setPointerCapture(event.pointerId)
            node.focus()
            dragging = i
            const [temp, speed] = fromEvent(event)
            grab = { x: event.clientX, y: event.clientY, moved: false,
                temp: group.curve[i][0] - temp, speed: group.curve[i][1] - speed }
        })
        node.addEventListener('pointermove', (event) => {
            if (dragging !== i) return
            // Ignore the small movements of a click
            grab.moved ||= Math.hypot(event.clientX - grab.x,
                event.clientY - grab.y) >= DRAG_START_PX
            if (!grab.moved) return
            lastClick = {}
            const [temp, speed] = fromEvent(event)
            place(i, temp + grab.temp, speed + grab.speed)
            showReadout(...group.curve[i])
            onChange()
        })
        const stop = () => {
            if (dragging !== i) return
            dragging = null
            hideReadout()
            update()
        }
        node.addEventListener('pointerup', stop)
        node.addEventListener('pointercancel', stop)
        // Not "dblclick": that also fires when the first click added the point
        node.addEventListener('click', (event) => {
            event.stopPropagation()
            if (grab?.moved) return
            const again = lastClick.i === i
                && event.timeStamp - lastClick.time < DOUBLE_CLICK_MS
            lastClick = again ? {} : { i, time: event.timeStamp }
            if (again) removePoint(i)
        })
        node.addEventListener('focus', () => {
            if (group.curve[i]) showReadout(...group.curve[i])
        })
        node.addEventListener('blur', hideReadout)
        node.addEventListener('keydown', (event) => {
            const [temp, speed] = group.curve[i]
            const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0],
                ArrowUp: [0, 0.01], ArrowDown: [0, -0.01] }
            const move = moves[event.key]
            if (move) {
                let to = speed + move[1]
                // Step over the speeds the fan can't run at
                if (to > 0 && to < group.minSpeed) to = move[1] > 0 ? group.minSpeed : 0
                place(i, temp + move[0], to)
                showReadout(...group.curve[i])
                onChange()
            } else if (event.key === 'Delete') removePoint(i)
            else return
            event.preventDefault()
        })
        return node
    }

    svg.addEventListener('click', (event) => {
        const [temp, speed] = fromEvent(event)
        const rounded = Math.round(temp)
        if (rounded < range[0] || rounded > range[1] || speed < -0.05 || speed > 1.1
            || group.curve.some((p) => Math.abs(p[0] - rounded) < 1)) return
        let i = group.curve.findIndex((p) => p[0] > rounded)
        if (i < 0) i = group.curve.length
        group.curve.splice(i, 0, [rounded, 0])
        place(i, rounded, speed)
        onChange()
    })
    svg.addEventListener('pointermove', (event) => {
        if (dragging != null) return
        const [temp] = fromEvent(event)
        const usable = group.curve.every((p) => p.every(Number.isFinite))
        if (temp < range[0] || temp > range[1] || !usable) return hideReadout()
        for (const [key, value] of Object.entries(
            { x1: x(temp), x2: x(temp), y1: PAD.top, y2: y(0) }))
            hover.setAttribute(key, value)
        hover.setAttribute('visibility', 'visible')
        showReadout(temp, speedAt(group.curve, temp))
    })
    svg.addEventListener('pointerleave', () => {
        if (dragging == null) hideReadout()
    })

    new ResizeObserver(([entry]) => {
        width = Math.max(260, entry.contentRect.width)
        height = Math.max(120, entry.contentRect.height)
        update()
    }).observe(box)
    return { update }
}
