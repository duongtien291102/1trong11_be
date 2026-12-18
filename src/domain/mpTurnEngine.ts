import type {
  MpCountryId,
  MpRngState,
  MpGameState,
  MpPendingEffect,
  MpPlayerStatus,
  MpStance,
  MpStats,
} from './multiplayer.js'

export type { MpGameState, MpPhase, MpRngState } from './multiplayer.js'

export interface MpCountryTuning {
  monthlyDecay: { health: number; sanity: number }
  sentenceReviewMod?: number
  minSentenceRatioForReview?: number
}

export interface SharedStanceBonus {
  stance: MpStance
  bonusType: 'funds' | 'health' | 'respect' | 'sanity'
  bonusAmount: number
}

export interface MpResolveContext {
  sharedBonus?: SharedStanceBonus | null
  sharedReputationDelta?: number
}

const STANCE_LABELS: Record<MpStance, string> = {
  HARD_LABOR: 'Lao động chăm chỉ',
  TRAIN_STUDY: 'Tập luyện và đọc sách',
  SOCIALIZE: 'Giao du khu giam',
  LAY_LOW: 'Nằm im giữ mình',
}

const SHARED_STANCE_BASE: Record<MpStance, { bonusType: SharedStanceBonus['bonusType']; base: number }> = {
  HARD_LABOR: { bonusType: 'funds', base: 15 },
  TRAIN_STUDY: { bonusType: 'health', base: 2 },
  SOCIALIZE: { bonusType: 'respect', base: 3 },
  LAY_LOW: { bonusType: 'sanity', base: 1 },
}

export function calculateSharedStanceBonus(
  activePlayers: Array<{ status: MpPlayerStatus; committedStance: MpStance | null }>,
): SharedStanceBonus | null {
  const active = activePlayers.filter(p => p.status === 'in_prison')
  if (active.length < 2) return null
  const firstStance = active[0]?.committedStance ?? null
  if (!firstStance) return null
  if (!active.every(p => p.committedStance === firstStance)) return null

  const spec = SHARED_STANCE_BASE[firstStance]
  return {
    stance: firstStance,
    bonusType: spec.bonusType,
    bonusAmount: Math.max(1, Math.round(spec.base * 0.25)),
  }
}

export function calculateSharedReputationDelta(
  activePlayers: Array<{ status: MpPlayerStatus; respect: number }>,
): -1 | 0 | 1 {
  const active = activePlayers.filter(p => p.status === 'in_prison')
  if (active.length < 2) return 0
  const avg = active.reduce((sum, p) => sum + p.respect, 0) / active.length
  if (avg >= 60) return 1
  if (avg <= 25) return -1
  return 0
}

export function hashSeedToUint32(seed: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function nextMpRng(state: MpRngState): { value: number; nextState: MpRngState } {
  const nextSeed = (Math.imul(state.seed >>> 0, 1664525) + 1013904223) >>> 0
  return {
    value: nextSeed / 4294967296,
    nextState: { seed: nextSeed, counter: state.counter + 1 },
  }
}

export function clampStat(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 100) / 100))
}

export function buildInitialMpGameState(params: {
  roomSeed: string
  playerId: string
  displayName: string
  countryId: MpCountryId
  crimeId: string
  sentenceTotal: number
  initialStats: MpStats
  familySupport: number
  gangTier: number
  isWrongful: boolean
}): MpGameState {
  const derivedSeed = hashSeedToUint32(`${params.roomSeed}:${params.playerId}`)
  return {
    currentMonth: 0,
    phase: 'EARLY',
    currentStance: null,
    rngState: { seed: derivedSeed, counter: 0 },
    player: {
      id: params.playerId,
      name: params.displayName,
      countryId: params.countryId,
      crimeId: params.crimeId,
      status: 'in_prison',
      stats: { ...params.initialStats },
      sentenceTotal: params.sentenceTotal,
      sentenceRemaining: params.sentenceTotal,
      served: 0,
      postMonth: 0,
      cleanMonths: 0,
      flags: {
        familySupport: params.familySupport,
        gangTier: params.gangTier,
        strikes: 0,
        solitaryMonths: 0,
        isSnitch: false,
        isWrongful: params.isWrongful,
      },
      consequenceTags: [],
    },
    eventLog: [],
    pendingEffects: [],
  }
}

function addSuppressedStat(
  stats: MpStats,
  deltas: { health?: number; sanity?: number; rehab?: number; respect?: number; funds?: number },
) {
  const rehab = stats.rehab
  const respect = stats.respect

  let rehabDelta = deltas.rehab ?? 0
  let respectDelta = deltas.respect ?? 0

  if (respect > 70 && rehabDelta > 0) rehabDelta *= 0.5
  if (rehab > 70 && respectDelta > 0) respectDelta *= 0.5

  stats.health = clampStat(stats.health + (deltas.health ?? 0))
  stats.sanity = clampStat(stats.sanity + (deltas.sanity ?? 0))
  stats.rehab = clampStat(stats.rehab + rehabDelta)
  stats.respect = clampStat(stats.respect + respectDelta)
  stats.funds = Math.round((stats.funds + (deltas.funds ?? 0)) * 100) / 100
}

export function resolveMpPlayerMonth(
  prev: MpGameState,
  stance: MpStance,
  countryTuning: MpCountryTuning,
  context?: MpResolveContext,
): MpGameState {
  const next = structuredClone(prev)
  if (next.player.status !== 'in_prison') return next

  next.currentMonth += 1
  next.currentStance = stance
  const p = next.player
  const month = next.currentMonth
  let rng = { ...next.rngState }
  let strikeGained = false

  // 1. Trigger scheduled pendingEffects for this month
  const remainingPending: MpPendingEffect[] = []
  for (const eff of next.pendingEffects) {
    if (eff.triggerMonth === month && eff.stats) {
      addSuppressedStat(p.stats, eff.stats)
    } else if (eff.triggerMonth > month) {
      remainingPending.push(eff)
    }
  }
  next.pendingEffects = remainingPending

  // 2. Stance or solitary
  const inSolitary = p.flags.solitaryMonths > 0
  if (inSolitary) {
    p.flags.solitaryMonths -= 1
    addSuppressedStat(p.stats, { health: -2, sanity: -4 })
  } else {
    if (stance === 'HARD_LABOR') {
      addSuppressedStat(p.stats, { rehab: 2, funds: 15, health: -2 })
    } else if (stance === 'TRAIN_STUDY') {
      if (p.stats.funds >= 10) {
        addSuppressedStat(p.stats, { funds: -5, health: 2, sanity: 2, rehab: 1 })
      } else {
        addSuppressedStat(p.stats, { health: 1, sanity: 2, rehab: 1 })
      }
    } else if (stance === 'SOCIALIZE') {
      const paid = p.stats.funds >= 10
      addSuppressedStat(p.stats, { respect: paid ? 3 : 1, rehab: -1, funds: paid ? -10 : 0 })
      if (p.stats.rehab < 35) {
        const rolled = nextMpRng(rng)
        rng = rolled.nextState
        if (rolled.value < 0.08) {
          const oldStrikes = p.flags.strikes
          const newStrikes = oldStrikes + 1
          p.flags.strikes = newStrikes
          strikeGained = true
          const extraSolitary = (Math.floor(newStrikes / 2) - Math.floor(oldStrikes / 2)) * 2
          p.flags.solitaryMonths += extraSolitary
        }
      }
    } else if (stance === 'LAY_LOW') {
      addSuppressedStat(p.stats, { sanity: 1, rehab: 1, respect: -1 })
    }
  }

  // 2b. Shared Stance bonus & Shared Reputation (MP-6)
  if (!inSolitary && context?.sharedBonus && context.sharedBonus.stance === stance) {
    addSuppressedStat(p.stats, {
      [context.sharedBonus.bonusType]: context.sharedBonus.bonusAmount,
    })
  }
  if (context?.sharedReputationDelta) {
    addSuppressedStat(p.stats, { respect: context.sharedReputationDelta })
  }

  // 3. Country passive decay + familySupport + peacemaker + bully roll
  addSuppressedStat(p.stats, {
    health: countryTuning.monthlyDecay.health,
    sanity: countryTuning.monthlyDecay.sanity,
  })

  if (p.flags.familySupport >= 2) {
    addSuppressedStat(p.stats, { funds: 10, sanity: 1 })
  }
  if (p.flags.familySupport >= 3) {
    addSuppressedStat(p.stats, { health: 1 })
  }
  if (p.stats.respect >= 60 && p.stats.rehab >= 60) {
    addSuppressedStat(p.stats, { rehab: 2 })
  }
  if (p.stats.respect < 20) {
    const rolled = nextMpRng(rng)
    rng = rolled.nextState
    if (rolled.value < 0.1) {
      addSuppressedStat(p.stats, { health: -5, sanity: -5 })
    }
  }

  if (strikeGained) {
    p.cleanMonths = 0
  } else {
    p.cleanMonths += 1
    if (p.cleanMonths >= 12 && p.flags.strikes > 0) {
      p.flags.strikes -= 1
      p.cleanMonths = 0
    }
  }

  next.rngState = rng

  // 4. Terminal / Sentence Review / Release progression
  if (p.stats.health <= 0) {
    p.stats.health = 0
    p.status = 'deceased'
    next.eventLog.push({
      month,
      title: 'Qua đời trong trại',
      text: 'Sức khỏe suy kiệt về 0.',
    })
  } else {
    p.served += 1
    p.sentenceRemaining = Math.max(0, p.sentenceRemaining - 1)
    if (
      countryTuning.sentenceReviewMod !== undefined &&
      p.sentenceRemaining > 0 &&
      p.served % 12 === 0 &&
      (p.totalReductionsCount ?? 0) < 2 &&
      !inSolitary &&
      p.flags.solitaryMonths === 0 &&
      p.served / p.sentenceTotal >= (countryTuning.minSentenceRatioForReview ?? 0.33)
    ) {
      const prob = Math.max(
        0,
        Math.min(0.85, ((p.stats.rehab - 50) / 100) * countryTuning.sentenceReviewMod - p.flags.strikes * 0.25 + (p.lawyerBonus ?? 0)),
      )
      p.lawyerBonus = 0
      const reviewRoll = nextMpRng(rng)
      rng = reviewRoll.nextState
      if (reviewRoll.value < prob) {
        const pctRoll = nextMpRng(rng)
        rng = pctRoll.nextState
        const pct = 15 + pctRoll.value * 15
        const reducedSoFar = p.reducedMonths ?? 0
        const room = Math.max(0, Math.floor(p.sentenceTotal / 2) - reducedSoFar)
        let reduction = Math.min(room, Math.round((p.sentenceRemaining * pct) / 100))
        if (reduction > 0 && p.sentenceRemaining - reduction <= 6 && p.sentenceRemaining <= room) {
          reduction = p.sentenceRemaining
        }
        if (reduction > 0) {
          p.sentenceRemaining = Math.max(0, p.sentenceRemaining - reduction)
          p.reducedMonths = reducedSoFar + reduction
          p.totalReductionsCount = (p.totalReductionsCount ?? 0) + 1
          next.eventLog.push({
            month,
            title: 'Xét giảm án định kỳ',
            text: `Hội đồng chấp thuận giảm ${reduction} tháng án phạt.`,
          })
        }
      } else {
        next.eventLog.push({
          month,
          title: 'Xét giảm án định kỳ',
          text: 'Kỳ xét giảm án kết thúc, thời hạn án giữ nguyên.',
        })
      }
      next.rngState = rng
    }
    if (p.sentenceRemaining === 0) {
      p.status = 'released'
      next.phase = 'POST_RELEASE'
      next.eventLog.push({
        month,
        title: 'Mãn hạn tù',
        text: 'Bạn đã chấp hành xong thời hạn án trong trại.',
      })
    } else {
      next.phase = p.served <= 12 ? 'EARLY' : p.served <= 48 ? 'MID' : 'LATE'
      next.eventLog.push({
        month,
        title: `Tháng ${month}`,
        text: `Hoàn thành chế độ ${STANCE_LABELS[stance]}.`,
      })
    }
  }

  if (next.eventLog.length > 60) {
    next.eventLog = next.eventLog.slice(-60)
  }
  return next
}
