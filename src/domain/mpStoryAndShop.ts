import type {
  MpCountryId,
  MpGameState,
  MpPurchaseAction,
  MpRngState,
  MpStance,
  MpStats,
} from './multiplayer.js'
import { clampStat, nextMpRng } from './mpTurnEngine.js'

export interface MpEventChoiceRaw {
  text: string
  dynamicCost?: boolean
  tags?: { add?: string[]; remove?: string[] }
  effects?: {
    stats?: Partial<MpStats>
    flags?: {
      gangTier?: number
      familySupport?: number
      isSnitch?: boolean
      isWrongful?: boolean
      strikes?: number
      solitaryMonths?: number
    }
    special?: {
      sentenceReductionPercent?: number
      addSentenceMonths?: number
      wrongfulExonerateChance?: number
      useEscapeFormula?: boolean
      failEffects?: { health: number; strikes: number; solitaryMonths: number; addSentenceMonths: number }
      triggerRecidivism?: boolean
    }
  }
  log: string
}

export interface MpEventRaw {
  id: string
  phase: 'EARLY' | 'MID' | 'LATE' | 'ANY' | 'POST_RELEASE'
  priority: 'MANDATORY' | 'HIGH' | 'NORMAL' | 'LOW'
  weight: number
  oneTime?: boolean
  cooldownMonths?: number
  tags?: string[]
  conditions?: {
    allOf?: Array<Record<string, unknown>>
    anyOf?: Array<Record<string, unknown>>
  }
  title: string
  description: string
  choices: MpEventChoiceRaw[]
}

export interface MpMonthlyItemRaw {
  id: string
  text?: string
  title?: string
  month?: number
  stance?: MpStance
  probability?: number
  countries?: string[]
  excludedCountries?: string[]
  conditions?: Record<string, unknown>
  effects?: Partial<MpStats>
}

export interface MpStoryCatalog {
  events: MpEventRaw[]
  micros: MpMonthlyItemRaw[]
  ambient: MpMonthlyItemRaw[]
  passive: MpMonthlyItemRaw[]
  seasonal: MpMonthlyItemRaw[]
  violenceRate: number
  legalCostMultiplier: number
  hasGangs: boolean
}

function addStats(stats: MpStats, deltas: Partial<MpStats>) {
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

function applyStrike(p: MpGameState['player'], amount: number) {
  const before = p.flags.strikes
  p.flags.strikes = Math.max(0, before + amount)
  if (amount > 0) {
    p.cleanMonths = 0
    if (p.status === 'in_prison') {
      p.flags.solitaryMonths += 2 * (Math.floor(p.flags.strikes / 2) - Math.floor(before / 2))
    }
    p.consequenceTags = p.consequenceTags.filter(t => t !== 'GOOD_CONDUCT')
  }
}

export function syncMpInmateContact(state: MpGameState): boolean {
  const p = state.player
  if (p.flags.hasInmateContact || p.status !== 'in_prison') return false
  if (
    p.stats.respect >= 45 ||
    p.consequenceTags.includes('TRUSTED_INMATE') ||
    p.consequenceTags.includes('GANG_MEMBER')
  ) {
    p.flags.hasInmateContact = true
    return true
  }
  return false
}

function matchClause(state: MpGameState, stance: MpStance, clause: Record<string, unknown>): boolean {
  const p = state.player
  const values: Record<string, number> = {
    ServedMonths: p.served,
    Health: p.stats.health,
    Sanity: p.stats.sanity,
    Rehab: p.stats.rehab,
    Respect: p.stats.respect,
    Funds: p.stats.funds,
    FamilySupport: p.flags.familySupport,
    GangTier: p.flags.gangTier,
    Strikes: p.flags.strikes,
    SentenceRemaining: p.sentenceRemaining,
    PostReleaseMonths: p.postMonth,
  }
  return Object.entries(clause).every(([key, value]) => {
    if (key === 'countries' || key === 'excludedCountries') {
      return Array.isArray(value) && value.includes(p.countryId) === (key === 'countries')
    }
    if (key === 'stance') return stance === value
    if (key === 'postReleaseMonth') return p.postMonth === value
    if (key === 'gangTier') return p.flags.gangTier === value
    if (key === 'isWrongful') return p.flags.isWrongful === value
    if (key === 'isSnitch') return p.flags.isSnitch === value
    if (key === 'hasTag') return typeof value === 'string' && p.consequenceTags.includes(value)
    if (key === 'notHasTag') return typeof value === 'string' && !p.consequenceTags.includes(value)
    const n = values[key.slice(3)]
    if (n === undefined || typeof value !== 'number') return true
    if (key.startsWith('min')) return n >= value
    if (key.startsWith('max')) return n <= value
    return true
  })
}

function choiceCost(choice: MpEventChoiceRaw, legalCostMultiplier: number): number {
  const funds = choice.effects?.stats?.funds
  if (funds === undefined || funds >= 0) return 0
  return Math.round(Math.abs(funds) * (choice.dynamicCost ? legalCostMultiplier : 1))
}

function hasAffordableChoice(event: MpEventRaw, state: MpGameState, legalCostMultiplier: number): boolean {
  if (!event.choices?.length) return false
  return event.choices.some(c => !c.dynamicCost || state.player.stats.funds >= choiceCost(c, legalCostMultiplier))
}

export function applyMpStoryForMonth(
  state: MpGameState,
  stance: MpStance,
  catalog: MpStoryCatalog,
  rngIn: MpRngState,
): { rng: MpRngState; recordedLog: boolean } {
  let rng = rngIn
  const p = state.player
  if (p.status !== 'in_prison') return { rng, recordedLog: false }
  const month = state.currentMonth
  const cooldowns = state.recentEventCooldowns ?? {}

  const phase = p.served <= 12 ? 'EARLY' : p.served <= 48 ? 'MID' : 'LATE'
  const eligible = catalog.events.filter(e => {
    if (e.phase !== phase && e.phase !== 'ANY') return false
    const last = cooldowns[e.id]
    if (last !== undefined && (e.oneTime || month - last < (e.cooldownMonths ?? 1))) return false
    const cond = e.conditions
    if (cond?.allOf && !cond.allOf.every(c => matchClause(state, stance, c))) return false
    if (cond?.anyOf && !cond.anyOf.some(c => matchClause(state, stance, c))) return false
    return hasAffordableChoice(e, state, catalog.legalCostMultiplier)
  })

  const mandatory = eligible.filter(e => {
    if (e.priority !== 'MANDATORY') return false
    if (e.id !== 'EVT_SNITCH_EXPOSED') return true
    const rolled = nextMpRng(rng)
    rng = rolled.nextState
    return (p.countryId === 'US' || p.countryId === 'SV' || p.stats.respect < 40) && rolled.value < 0.08
  })

  let selected: MpEventRaw | undefined
  if (mandatory.length > 0) {
    const maxW = Math.max(...mandatory.map(e => e.weight))
    selected = mandatory.find(e => e.weight === maxW)
  } else {
    const pool = eligible.filter(e => e.priority !== 'MANDATORY')
    const triggerRoll = nextMpRng(rng)
    rng = triggerRoll.nextState
    if (pool.length > 0 && triggerRoll.value < 0.28) {
      const weights = pool.map(e => {
        if (!(e.tags ?? []).includes('VIOLENCE')) return Math.max(1, e.weight)
        return Math.max(1, e.weight * (stance === 'LAY_LOW' ? 0.5 : 1) * catalog.violenceRate)
      })
      const total = weights.reduce((a, b) => a + b, 0)
      const pickRoll = nextMpRng(rng)
      rng = pickRoll.nextState
      let cursor = pickRoll.value * total
      for (let i = 0; i < pool.length; i++) {
        cursor -= weights[i]!
        if (cursor <= 0) {
          selected = pool[i]
          break
        }
      }
      selected ??= pool[pool.length - 1]
    }
  }

  if (selected) {
    state.pendingEventId = selected.id
    return { rng, recordedLog: true }
  }

  // Quiet month: pick a rich story from the 208 monthly events (seasonal / passive / micro / ambient)
  const calMonth = ((month - 1) % 12) + 1
  const matchItem = (item: MpMonthlyItemRaw) => {
    if (item.countries && !item.countries.includes(p.countryId)) return false
    if (item.excludedCountries && item.excludedCountries.includes(p.countryId)) return false
    if (item.stance && item.stance !== stance) return false
    if (item.conditions && !matchClause(state, stance, item.conditions)) return false
    return true
  }

  const seasonalPool = catalog.seasonal.filter(i => i.month === calMonth && matchItem(i))
  const passivePool = catalog.passive.filter(i => matchItem(i))
  const generalPool = [...catalog.micros, ...catalog.ambient].filter(i => matchItem(i))

  let chosen: MpMonthlyItemRaw | undefined
  let logTitle = 'Sinh hoạt trong trại'
  const rSeasonal = nextMpRng(rng)
  rng = rSeasonal.nextState
  if (seasonalPool.length > 0 && rSeasonal.value < 0.35) {
    const idxRoll = nextMpRng(rng)
    rng = idxRoll.nextState
    chosen = seasonalPool[Math.floor(idxRoll.value * seasonalPool.length)]
    logTitle = 'Dịp lễ & mùa'
  } else {
    const rPassive = nextMpRng(rng)
    rng = rPassive.nextState
    if (passivePool.length > 0 && rPassive.value < 0.2) {
      const idxRoll = nextMpRng(rng)
      rng = idxRoll.nextState
      chosen = passivePool[Math.floor(idxRoll.value * passivePool.length)]
      logTitle = 'Nhịp sống theo chế độ'
    } else if (generalPool.length > 0) {
      const idxRoll = nextMpRng(rng)
      rng = idxRoll.nextState
      chosen = generalPool[Math.floor(idxRoll.value * generalPool.length)]
    }
  }

  if (chosen) {
    const storyText = chosen.text || chosen.title || 'Một tháng trôi qua lặng lẽ sau song sắt.'
    state.eventLog.push({ month, title: chosen.title && chosen.text ? chosen.title : logTitle, text: storyText })
    return { rng, recordedLog: true }
  }
  return { rng, recordedLog: false }
}

export function resolveMpPlayerChoice(
  prev: MpGameState,
  event: MpEventRaw,
  choiceIndex: number,
  legalCostMultiplier: number,
): { nextState: MpGameState; logText: string } {
  const next = structuredClone(prev)
  const p = next.player
  const choice = event.choices[choiceIndex]
  if (!choice) throw new Error('Lựa chọn không hợp lệ.')
  const cost = choiceCost(choice, legalCostMultiplier)
  if (choice.dynamicCost && p.stats.funds < cost) {
    throw new Error('Không đủ tiền lưu ký cho lựa chọn này.')
  }

  let rng = { ...next.rngState }
  const statsDelta: Partial<MpStats> = { ...(choice.effects?.stats ?? {}) }
  if (choice.dynamicCost && statsDelta.funds && statsDelta.funds < 0) statsDelta.funds = -cost
  const peace = p.stats.respect >= 60 && p.stats.rehab >= 60
  if (statsDelta.health && statsDelta.health < 0 && (event.tags ?? []).includes('VIOLENCE') && peace) {
    statsDelta.health *= 0.5
  }
  addStats(p.stats, statsDelta)

  const flags = choice.effects?.flags
  if (flags?.gangTier !== undefined) p.flags.gangTier = flags.gangTier
  if (flags?.familySupport) {
    if (p.countryId === 'SV') {
      if (flags.familySupport < 0) p.flags.familySupport = Math.max(0, Math.min(3, p.flags.familySupport + flags.familySupport))
    } else {
      p.flags.familySupport = Math.max(0, Math.min(3, p.flags.familySupport + flags.familySupport))
    }
  }
  if (flags?.isSnitch !== undefined) p.flags.isSnitch = flags.isSnitch
  if (flags?.isWrongful !== undefined) p.flags.isWrongful = flags.isWrongful
  if (flags?.strikes) applyStrike(p, flags.strikes)
  if (flags?.solitaryMonths) p.flags.solitaryMonths += flags.solitaryMonths

  if (choice.tags?.add) {
    for (const tag of choice.tags.add) {
      if (!p.consequenceTags.includes(tag)) p.consequenceTags.push(tag)
    }
  }
  if (choice.tags?.remove) {
    p.consequenceTags = p.consequenceTags.filter(t => !choice.tags!.remove!.includes(t))
  }

  let text = choice.log
  const special = choice.effects?.special
  if (special?.wrongfulExonerateChance && p.flags.isWrongful) {
    const rolled = nextMpRng(rng)
    rng = rolled.nextState
    if (rolled.value < special.wrongfulExonerateChance) {
      p.status = 'released'
      p.sentenceRemaining = 0
      text = 'Bản án đã bị hủy. Bạn được minh oan!'
    }
  } else if (special?.sentenceReductionPercent) {
    const reducedSoFar = p.reducedMonths ?? 0
    const room = Math.max(0, Math.floor(p.sentenceTotal / 2) - reducedSoFar)
    const reduction = Math.min(room, Math.round((p.sentenceRemaining * special.sentenceReductionPercent) / 100))
    if (reduction > 0) {
      p.sentenceRemaining = Math.max(0, p.sentenceRemaining - reduction)
      p.reducedMonths = reducedSoFar + reduction
      text += ` Giảm ${reduction} tháng.`
    } else {
      text += ' Đã chạm mức giảm án tối đa (50%).'
    }
  }

  if (special?.useEscapeFormula) {
    const prob = Math.max(0.05, Math.min(0.5, 0.1 + p.stats.respect / 500 + p.stats.health / 500 - p.flags.strikes * 0.1))
    const rolled = nextMpRng(rng)
    rng = rolled.nextState
    if (rolled.value < prob) {
      p.status = 'released'
      p.sentenceRemaining = 0
      text = 'Bạn đã trốn thoát thành công!'
    } else if (special.failEffects) {
      const f = special.failEffects
      addStats(p.stats, { health: f.health })
      applyStrike(p, f.strikes)
      p.flags.solitaryMonths += f.solitaryMonths
      p.sentenceRemaining += f.addSentenceMonths
      p.sentenceTotal += f.addSentenceMonths
      text = `Vượt ngục thất bại. Tăng thêm ${f.addSentenceMonths} tháng án phạt.`
    }
  }

  if (special?.addSentenceMonths) {
    p.sentenceRemaining += special.addSentenceMonths
    p.sentenceTotal += special.addSentenceMonths
    text += ` Tòa án tuyên tăng thêm ${special.addSentenceMonths} tháng án phạt.`
  }

  if (p.status !== 'released' && p.stats.health <= 0) {
    p.stats.health = 0
    p.status = 'deceased'
  } else if (p.status === 'in_prison' && p.sentenceRemaining === 0) {
    p.status = 'released'
    next.phase = 'POST_RELEASE'
  }

  next.rngState = rng
  next.pendingEventId = null
  next.recentEventCooldowns = { ...(next.recentEventCooldowns ?? {}), [event.id]: next.currentMonth }
  const unlocked = syncMpInmateContact(next)
  const finalText = unlocked ? `${text} · Mở khóa mục chi tiêu Bạn tù cho cả ván.` : text
  next.eventLog.push({ month: next.currentMonth, title: event.title, text: finalText })
  if (next.eventLog.length > 60) next.eventLog = next.eventLog.slice(-60)
  return { nextState: next, logText: finalText }
}

interface MpPurchaseSpec {
  name: string
  cost: number
  category: 'canteen' | 'inmate' | 'black_market'
  countries?: MpCountryId[]
  excludedCountries?: MpCountryId[]
  stats?: Partial<MpStats>
  riskBase?: number
  riskSv?: number
}

export const MP_PURCHASES: Record<MpPurchaseAction, MpPurchaseSpec> = {
  medicine: { name: 'Thuốc bổ (+5 sức khỏe)', cost: 30, category: 'canteen', stats: { health: 5 } },
  letter: { name: 'Gửi thư (+1 hậu phương)', cost: 50, category: 'canteen' },
  lawyer: { name: 'Tư vấn luật (+5 điểm % kỳ xét)', cost: 100, category: 'canteen' },
  discipline: { name: 'Chạy điểm (−1 vi phạm)', cost: 150, category: 'canteen' },
  vn_care_pack: { name: 'Cà phê & mì gói căng-tin (+5 tinh thần, +3 uy tín)', cost: 35, category: 'canteen', countries: ['VN'], stats: { sanity: 5, respect: 3 } },
  vn_vocational_books: { name: 'Sách học nghề & dầu gió (+4 cải tạo, +3 sức khỏe)', cost: 55, category: 'canteen', countries: ['VN'], stats: { rehab: 4, health: 3 } },
  us_commissary_snack: { name: 'Đồ Commissary & Radio (+6 tinh thần, +2 sức khỏe)', cost: 45, category: 'canteen', countries: ['US'], stats: { sanity: 6, health: 2 } },
  us_phone_card: { name: 'Thẻ gọi điện & JPay (+5 tinh thần, +2 cải tạo, +1 hậu phương)', cost: 70, category: 'canteen', countries: ['US'], stats: { sanity: 5, rehab: 2 } },
  sv_ration_trade: { name: 'Đổi khẩu phần & nước sạch (+6 sức khỏe, +3 tinh thần)', cost: 55, category: 'canteen', countries: ['SV'], stats: { health: 6, sanity: 3 } },
  sv_cell_protection: { name: 'Lệ phí bảo kê buồng (+7 uy tín, −2 cải tạo)', cost: 85, category: 'canteen', countries: ['SV'], stats: { respect: 7, rehab: -2 } },
  no_grocery_cook: { name: 'Siêu thị trại & tự nấu ăn (+6 sức khỏe, +6 tinh thần)', cost: 40, category: 'canteen', countries: ['NO'], stats: { health: 6, sanity: 6 } },
  no_course_material: { name: 'Giáo trình & đồ thể thao (+5 cải tạo, +4 sức khỏe)', cost: 65, category: 'canteen', countries: ['NO'], stats: { rehab: 5, health: 4 } },
  inmate_laundry: { name: 'Thuê bạn tù phụ việc & giặt đồ (+5 sức khỏe, +3 tinh thần, −1 cải tạo)', cost: 25, category: 'inmate', stats: { health: 5, sanity: 3, rehab: -1 } },
  inmate_intel: { name: 'Mua tin nội bộ khu giam (+6 uy tín, +3 tinh thần)', cost: 40, category: 'inmate', stats: { respect: 6, sanity: 3 } },
  inmate_smokes: { name: 'Thuốc lá & đồ trao đổi (+7 uy tín, +4 tinh thần, −2 cải tạo)', cost: 50, category: 'inmate', stats: { respect: 7, sanity: 4, rehab: -2 }, riskBase: 0.1 },
  bm_burner_phone: { name: 'Điện thoại lậu & SIM (+14 tinh thần, +1 hậu phương, −4 cải tạo)', cost: 110, category: 'black_market', stats: { sanity: 14, rehab: -4 }, riskBase: 0.25, riskSv: 0.4 },
  bm_hooch: { name: 'Rượu tự ủ / hàng giải sầu (+16 tinh thần, −5 sức khỏe, −4 cải tạo)', cost: 65, category: 'black_market', stats: { sanity: 16, health: -5, rehab: -4 }, riskBase: 0.2, riskSv: 0.35 },
  bm_contraband_deal: { name: 'Tuồn hàng lậu / lót tay ngầm (+10 uy tín, −5 cải tạo)', cost: 140, category: 'black_market', excludedCountries: ['NO'], stats: { respect: 10, rehab: -5 }, riskBase: 0.3, riskSv: 0.45 },
}

export function applyMpPlayerPurchase(
  prev: MpGameState,
  action: MpPurchaseAction,
  hasGangs: boolean,
): { nextState: MpGameState; caught: boolean; scammed: boolean; outcomeNote: string } {
  const spec = MP_PURCHASES[action]
  if (!spec) throw new Error('Mặt hàng không hợp lệ.')
  const next = structuredClone(prev)
  const p = next.player
  const month = next.currentMonth
  if (p.status !== 'in_prison') throw new Error('Chỉ có thể chi tiêu khi đang trong trại.')
  if (next.pendingEventId) throw new Error('Hãy xử lý biến cố đang chờ trước khi chi tiêu.')
  if ((p.spentMonth ?? -1) === month) throw new Error('Bạn đã chi tiêu 1 lần trong tháng này.')
  if (p.flags.solitaryMonths > 0 && action !== 'lawyer') throw new Error('Đang bị biệt giam — chỉ có thể liên hệ luật sư.')
  if (spec.category === 'inmate' && !p.flags.hasInmateContact) throw new Error('Chưa mở khóa mục chi tiêu Bạn tù.')
  if (spec.countries && !spec.countries.includes(p.countryId)) throw new Error('Mặt hàng không bán tại quốc gia này.')
  if (spec.excludedCountries && spec.excludedCountries.includes(p.countryId)) throw new Error('Mặt hàng không khả dụng tại quốc gia này.')
  if (action === 'letter' && (p.countryId === 'SV' || p.flags.familySupport >= 3)) throw new Error('Không thể gửi thư lúc này.')
  if (action === 'discipline' && (p.countryId === 'NO' || p.flags.strikes <= 0)) throw new Error('Không thể chạy điểm lúc này.')
  if (action === 'lawyer' && ((p.lawyerBonus ?? 0) >= 0.15 || (p.totalReductionsCount ?? 0) >= 2)) throw new Error('Đã đạt mức tư vấn luật tối đa.')
  if (p.stats.funds < spec.cost) throw new Error('Không đủ tiền lưu ký.')

  p.spentMonth = month
  let rng = { ...next.rngState }
  let caught = false
  let scammed = false
  let outcomeNote = ''
  const risk =
    action === 'inmate_intel'
      ? (p.stats.respect < 30 ? 0.25 : 0)
      : p.countryId === 'SV' && spec.riskSv !== undefined
        ? spec.riskSv
        : (spec.riskBase ?? 0)

  const roll = () => {
    const r = nextMpRng(rng)
    rng = r.nextState
    return r.value
  }

  if (action === 'inmate_intel') {
    if (risk > 0 && roll() < risk) {
      addStats(p.stats, { funds: -spec.cost })
      scammed = true
      outcomeNote = 'Uy tín thấp — bạn bị bạn tù lừa mất tiền mà không lấy được tin gì.'
    } else {
      addStats(p.stats, { ...spec.stats, funds: -spec.cost })
      outcomeNote = 'Bạn nắm thêm tin tức ngầm trong khu giam.'
    }
  } else if (action === 'inmate_smokes') {
    addStats(p.stats, { ...spec.stats, funds: -spec.cost })
    if (risk > 0 && roll() < risk) {
      applyStrike(p, 1)
      caught = true
      outcomeNote = 'Bị quản giáo nhắc nhở vì trao đổi đồ lén (+1 vi phạm).'
    } else outcomeNote = 'Giao dịch kín đáo với bạn tù diễn ra êm thấm.'
  } else if (action === 'bm_burner_phone') {
    if (risk > 0 && roll() < risk) {
      addStats(p.stats, { funds: -spec.cost, rehab: -6 })
      applyStrike(p, 1)
      caught = true
      outcomeNote = 'Bị khám buồng đột xuất — tịch thu điện thoại lậu (+1 vi phạm, −6 cải tạo).'
    } else {
      addStats(p.stats, { ...spec.stats, funds: -spec.cost })
      if (p.flags.familySupport < 3) p.flags.familySupport++
      outcomeNote = 'Giữ được liên lạc bí mật với bên ngoài qua điện thoại lậu.'
    }
  } else if (action === 'bm_hooch') {
    addStats(p.stats, { ...spec.stats, funds: -spec.cost })
    if (risk > 0 && roll() < risk) {
      addStats(p.stats, { health: -5 })
      applyStrike(p, 1)
      caught = true
      outcomeNote = 'Mùi rượu tự ủ bị phát hiện khi điểm danh (+1 vi phạm, −5 sức khỏe).'
    } else outcomeNote = 'Tạm quên áp lực song sắt trong một đêm.'
  } else if (action === 'bm_contraband_deal') {
    if (risk > 0 && roll() < risk) {
      addStats(p.stats, { funds: -spec.cost, rehab: -5 })
      applyStrike(p, 2)
      caught = true
      outcomeNote = 'Đường dây tuồn hàng bị lộ — bạn bị bắt quả tang (+2 vi phạm).'
    } else {
      addStats(p.stats, { ...spec.stats, funds: -spec.cost })
      if (hasGangs && !p.consequenceTags.includes('GANG_MEMBER')) p.consequenceTags.push('GANG_MEMBER')
      outcomeNote = hasGangs ? 'Móc nối thành công — nhận bảo kê băng đảng.' : 'Móc nối lót tay ngầm thành công.'
    }
  } else {
    addStats(p.stats, { ...spec.stats, funds: -spec.cost })
    if (action === 'letter') p.flags.familySupport = Math.min(3, p.flags.familySupport + 1)
    if (action === 'us_phone_card' && p.flags.familySupport < 3) p.flags.familySupport++
    if (action === 'lawyer') p.lawyerBonus = Math.min(0.15, (p.lawyerBonus ?? 0) + 0.05)
    if (action === 'discipline') applyStrike(p, -1)
  }

  if (p.stats.health <= 0) {
    p.stats.health = 0
    p.status = 'deceased'
  }

  next.rngState = rng
  const unlocked = syncMpInmateContact(next)
  const title = spec.category === 'black_market' ? 'Chợ đen' : spec.category === 'inmate' ? 'Trao đổi bạn tù' : 'Chi tiêu'
  const detail = outcomeNote ? ` · ${outcomeNote}` : ''
  const unlockNote = unlocked ? ' · Mở khóa mục chi tiêu Bạn tù cho cả ván.' : ''
  next.eventLog.push({ month, title, text: `${spec.name} · −${spec.cost}${detail}${unlockNote}` })
  if (next.eventLog.length > 60) next.eventLog = next.eventLog.slice(-60)
  return { nextState: next, caught, scammed, outcomeNote }
}
