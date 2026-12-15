/** Protocol badge pinned to the token image's bottom-right corner (same trick as FROGR's vflag). */
export function DexFlag({ dex }: { dex: string | null }) {
  const d = (dex ?? '').toLowerCase()
  if (!d) return null
  if (d === 'pump-fun') {
    return <img className="dexflag" src="/badges/pump-bonding.png" alt="" title="pump.fun bonding curve" draggable={false} />
  }
  if (d === 'pumpswap') {
    return <img className="dexflag" src="/badges/pump-swap.png" alt="" title="PumpSwap" draggable={false} />
  }
  if (d.startsWith('raydium')) {
    const label = d === 'raydium-clmm' ? 'Raydium CLMM' : d === 'raydium-launchlab' ? 'Raydium LaunchLab' : 'Raydium'
    return <img className="dexflag" src="/badges/raydium.webp" alt="" title={label} draggable={false} />
  }
  if (d.startsWith('meteora')) {
    const label = d === 'meteora-damm-v2' ? 'Meteora DAMM v2' : d === 'meteora-dbc' ? 'Meteora DBC' : 'Meteora'
    return <img className="dexflag" src="/badges/meteora.webp" alt="" title={label} draggable={false} />
  }
  if (d === 'orca') {
    return <img className="dexflag" src="/badges/orca.webp" alt="" title="Orca" draggable={false} />
  }
  return (
    <span className="dexflag mono" title={dex ?? ''}>
      {d.slice(0, 2).toUpperCase()}
    </span>
  )
}

