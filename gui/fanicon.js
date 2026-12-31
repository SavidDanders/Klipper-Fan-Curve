// A small fan that turns while the real one does.
//
// This file may be distributed under the terms of the GNU GPLv3 license.
import { icon } from './icons.js'

const TURN_MS = 800 // one turn at full speed

export function fanIcon() {
    const svg = icon('fan')
    const node = document.createElement('span')
    node.setAttribute('role', 'img')
    node.append(svg)

    const turn = svg.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(360deg)' }],
        { duration: TURN_MS, iterations: Infinity })
    turn.pause()
    const still = matchMedia('(prefers-reduced-motion: reduce)')

    // Takes a fan's status from Klipper, which is empty when it isn't known
    const update = ({ speed, rpm, stalled }) => {
        const spinning = speed > 0 && rpm !== 0
        const text = speed == null ? 'No status yet'
            : spinning ? `Spinning at ${Math.round(speed * 100)}%`
                : speed > 0 ? 'Not spinning' : 'Off'
        node.className = `fan-icon ${speed == null ? 'unknown'
            : stalled ? 'stalled' : spinning ? 'spinning' : ''}`
        node.title = text
        node.setAttribute('aria-label', text)
        if (spinning && !still.matches) {
            // Slow fans still have to be seen turning
            turn.updatePlaybackRate(0.2 + 0.8 * speed)
            if (turn.playState !== 'running') turn.play()
        } else if (turn.playState === 'running') turn.pause()
    }
    update({})
    return { node, update }
}
