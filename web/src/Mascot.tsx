import { useEffect, useMemo, useState } from 'react'

/**
 * FROGR's operator mascot, copied from the main app (operator.tsx): a pixel frog drawn as
 * 1px cells with one cell of air between them. Every row is mirror-symmetric; the grid is
 * the favicon's 12x12 shape, cell for cell.
 *
 * It blinks on a random loop, hops (CSS), and shows the excited frame on a graduation event.
 * `alive` drives the feed state — false desaturates it and stops the hop.
 */

const IDLE = [
  '  ##    ##  ',
  ' ##o#  #o## ',
  ' ##o#  #o## ',
  ' ########## ',
  '############',
  '############',
  '##oooooooo##',
  '##oooooooo##',
  ' ########## ',
  ' ########## ',
  ' ##      ## ',
  ' ##      ## ',
]

const BLINK = IDLE.map((row, y) => (y === 1 || y === 2 ? row.replace(/o/g, '#') : row))

const EXCITED = [
  '  ##    ##  ',
  ' #oo#  #oo# ',
  ' #oo#  #oo# ',
  ' ########## ',
  '############',
  '##oooooooo##',
  '##oooooooo##',
  '##oooooooo##',
  ' ########## ',
  ' ########## ',
  '###      ###',
  '##        ##',
]

function shadows(rows: string[], on: number, target: string, color: string) {
  const out: string[] = []
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] === target) out.push(`${x * on + 1}px ${y * on + 1}px 0 0 ${color}`)
    }
  })
  return out
}

export function Mascot({ px = 3, alive = true }: { px?: number; alive?: boolean }) {
  const [blink, setBlink] = useState(false)
  const [excited, setExcited] = useState(false)

  useEffect(() => {
    let timer = 0
    const loop = () => {
      setBlink(true)
      window.setTimeout(() => setBlink(false), 120)
      timer = window.setTimeout(loop, 2800 + Math.random() * 3400)
    }
    timer = window.setTimeout(loop, 2200)

    const onGrad = () => {
      setExcited(true)
      window.setTimeout(() => setExcited(false), 1000)
    }
    window.addEventListener('ascreener:graduated', onGrad)

    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('ascreener:graduated', onGrad)
    }
  }, [])

  const frame = excited ? EXCITED : blink ? BLINK : IDLE

  const body = useMemo(() => shadows(frame, px, '#', 'var(--accent)'), [frame, px])
  const eyes = useMemo(() => shadows(frame, px, 'o', '#0a0a0b'), [frame, px])

  return (
    <span
      className={'mascot' + (alive ? '' : ' offline')}
      style={{ width: frame[0].length * px + 1, height: frame.length * px + 1 }}
      title={alive ? 'live feed' : 'feed stalled'}
      role="img"
      aria-label={alive ? 'live feed' : 'feed stalled'}
    >
      <span className="px body" style={{ boxShadow: body.join(',') }} />
      <span className="px eyes" style={{ boxShadow: eyes.join(',') }} />
    </span>
  )
}
