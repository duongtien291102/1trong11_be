import type {
  MpCaseBrief,
  MpCountryId,
  MpDilemmaId,
  MpDilemmaOption,
  MpGameState,
  MpOutsideAction,
  MpPendingEffect,
  MpPlayerStatus,
  MpRngState,
  MpStance,
  MpStats,
  MpTransferAction,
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
  for (const memory of next.transferMemories ?? []) {
    if (memory.month === prev.currentMonth) pushMpLog(next, next.currentMonth, 'Chuyện tháng trước', memory.text)
  }
  delete next.transferMemories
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

export function reduceMpSentencePercent(
  player: MpGameState['player'],
  percent: number,
): number {
  const reducedSoFar = player.reducedMonths ?? 0
  const capRoom = Math.floor(player.sentenceTotal / 2) - reducedSoFar
  let reduction = Math.min(capRoom, Math.round((player.sentenceRemaining * percent) / 100))
  if (reduction <= 0) return 0
  if (player.sentenceRemaining - reduction <= 6 && player.sentenceRemaining <= capRoom) {
    reduction = player.sentenceRemaining
  }
  player.sentenceRemaining = Math.max(0, player.sentenceRemaining - reduction)
  player.reducedMonths = reducedSoFar + reduction
  return reduction
}

export function increaseMpSentenceMonths(
  player: MpGameState['player'],
  months: number,
): void {
  if (months <= 0) return
  player.sentenceRemaining += months
  player.sentenceTotal += months
}

function addMpStrike(player: MpGameState['player'], delta: number): void {
  if (delta <= 0) return
  const before = player.flags.strikes
  const after = before + delta
  player.flags.strikes = after
  player.cleanMonths = 0
  if (player.status === 'in_prison') {
    player.flags.solitaryMonths += (Math.floor(after / 2) - Math.floor(before / 2)) * 2
  }
}

function pushMpLog(state: MpGameState, month: number, title: string, text: string): void {
  state.eventLog.push({ month, title, text })
  if (state.eventLog.length > 30) {
    state.eventLog = state.eventLog.slice(-30)
  }
}

function addUniqueTag(tags: string[], tag: string): void {
  if (!tags.includes(tag)) tags.push(tag)
}

export function buildMpCaseBrief(params: {
  crimeId: string
  crimeName?: string
  crimeCategory?: string
  isWrongful?: boolean
}): MpCaseBrief {
  const title = params.crimeName ?? params.crimeId
  if (params.isWrongful || params.crimeId === 'WRONGFUL') {
    return {
      kicker: 'HỒ SƠ ĐỒNG PHẠM · ÁN OAN TẬP THỂ (18+)',
      title: `Kỳ án ép cung: ${title}`,
      synopsis:
        'Cả nhóm bị tống vào chung một xe thùng bít bùng cho một tội ác không ai thực hiện. Hồ sơ điều tra đầy vết dàn dựng, và công tố viên chỉ cần một người trong nhóm ký giấy chỉ tội những người còn lại để khép án.',
      stakes: 'Giữ trọn lời thề sinh tử cùng nhau kháng án, hay giẫm lên xác bạn để bước ra cổng trại sớm?',
    }
  }
  switch (params.crimeCategory) {
    case 'WHITE_COLLAR':
    case 'CYBER':
      return {
        kicker: 'HỒ SƠ ĐỒNG PHẠM · TỘI PHẠM CỔ CỒN TRẮNG & MẠNG (18+)',
        title: `Đường dây sụp đổ: ${title}`,
        synopsis:
          'Đội đặc nhiệm ập vào lúc 3 giờ sáng khi máy chủ chưa kịp xóa dấu vết. Các ngươi từng chia nhau rượu ngoại và bạc tỷ, giờ bị còng chung trong một phân khu — trong khi chiếc ví lạnh chứa khoản quỹ đen cuối cùng ngoài đời vẫn chưa ai mở khóa.',
        stakes: 'Ai giữ miệng sẽ còn phần chia ngày về; ai bán đứng đồng bọn cho cơ quan điều tra sẽ mang vết máu phản bội.',
      }
    case 'VIOLENT':
      return {
        kicker: 'HỒ SƠ ĐỒNG PHẠM · ÁN MÁU ĐÊM ĐEN (18+)',
        title: `Đêm định mệnh: ${title}`,
        synopsis:
          'Một cuộc thanh trừng vượt quá tầm kiểm soát để lại vũng máu lạnh dưới ánh đèn cao áp. Không ai kịp cao chạy xa bay — tất cả bị tống giam cùng mức án nặng và cùng một dãy buồng sắt.',
        stakes: 'Trong bốn bức tường đầy thù hận này, đồng phạm hôm qua có thể là lá chắn sống hoặc lưỡi dao găm sau lưng hôm nay.',
      }
    case 'NARCOTICS':
    case 'ORGANIZED_SPECIAL':
      return {
        kicker: 'HỒ SƠ ĐỒNG PHẠM · ĐƯỜNG DÂY NGẦM & HÀNG TRẮNG (18+)',
        title: `Chuyến hàng đẫm máu: ${title}`,
        synopsis:
          'Điểm giao hàng bị vây ráp bất ngờ như thể có nội gián báo tin từ trước. Cả toán chân rết bị quăng vào cùng một buồng giam giữa sự nghi kỵ điên cuồng và áp lực bịt đầu mối từ ông trùm bên ngoài.',
        stakes: 'Luật ngầm chỉ có một: kẻ làm chim mồi nếu bị lộ sẽ không toàn mạng rời khỏi khu giam.',
      }
    default:
      return {
        kicker: 'HỒ SƠ ĐỒNG PHẠM · PHI VỤ VỠ LỞ (18+)',
        title: `Phi vụ thất bại: ${title}`,
        synopsis:
          'Còi báo động rú vang đúng phút rút lui khiến cả nhóm sa lưới trên cùng một hiện trường. Phần chiến lợi phẩm chôn giấu bên ngoài vẫn còn nằm dưới đất, chờ kẻ nào sống sót bước ra khỏi cổng trại trước tiên.',
        stakes: 'Bọc lót cho nhau qua những đợt lục soát đẫm máu, hay âm thầm dọn đường độc chiếm tất cả?',
      }
  }
}

export interface MpDilemmaTemplate {
  id: MpDilemmaId
  kicker: string
  title: string
  description: string
  options: MpDilemmaOption[]
}

const MP_DILEMMA_TEMPLATES: Record<MpDilemmaId, MpDilemmaTemplate> = {
  DILEMMA_INTERROGATION_00: {
    id: 'DILEMMA_INTERROGATION_00',
    kicker: 'THÁNG 0 · PHÒNG HỎI CUNG BIỆT LẬP (BỎ PHIẾU KÍN)',
    title: 'Mật ước của Công tố viên trước giờ nhập buồng',
    description:
      'Trước khi bị tống vào buồng giam chung, từng người bị khóa tay vào ghế sắt trong phòng thẩm vấn riêng. Điều tra viên đập tập hồ sơ xuống bàn: "Ký bản khai đổ trách nhiệm chủ mưu cho đám đồng bọn kia, mày được cắt ngay 20% án và lót tay 120 Funds lưu ký. Tên người khai sẽ được niêm phong tuyệt mật!"',
    options: [
      {
        id: 'SILENT',
        label: 'Cắn răng ngậm miệng — giữ trọn luật đồng phạm',
        hint: 'Nếu cả nhóm cùng im lặng: tất cả giữ nguyên án gốc, +8 Uy tín, +6 Tinh thần. Nếu bị đứa khác đâm lén: bạn hứng +15% tháng án!',
      },
      {
        id: 'SNITCH',
        label: 'Ký mật ước bán đứng đồng bọn đổi lấy giảm án',
        hint: 'Giảm 20% án + 120 Funds (mang dấu mật Snitch). Nhưng nếu TẤT CẢ cùng bán đứng nhau: hủy ưu đãi, cả lũ ăn thêm +10% án!',
      },
    ],
  },
  DILEMMA_SHAKEDOWN: {
    id: 'DILEMMA_SHAKEDOWN',
    kicker: 'BIẾN CỐ CẢ BUỒNG · LỤC SOÁT ĐỘT XUẤT (BỎ PHIẾU KÍN)',
    title: 'Gói hàng trắng & lưỡi dao tự chế dưới gầm bệ ngủ',
    description:
      'Đội cơ động đạp tung cửa sắt lúc nửa đêm, lôi từ khe gạch giữa buồng ra một gói bột trắng và thanh sắt mài nhọn. Đội trưởng lên đạn dùi cui: "Một đứa bước ra nhận thì một đứa đi hầm tối. Không đứa nào nhận thì cả phòng ăn đòn tập thể!"',
    options: [
      {
        id: 'TAKE_FALL',
        label: 'Bước ra nhận tội thay cả buồng',
        hint: 'Chịu +2 vi phạm (biệt giam), −8 Sức khỏe, nhưng +22 Uy tín và cứu sạch hồ sơ cho đồng bọn.',
      },
      {
        id: 'KEEP_MOUTH_SHUT',
        label: 'Cúi mặt im lặng chờ xem ai lên tiếng',
        hint: 'Thoát nạn nếu có người nhận thay. Nếu không ai nhận và không ai chỉ điểm: cả phòng bị phạt tập thể (−8 SK, −10 TT, −5 CT).',
      },
      {
        id: 'FRAME_CELLMATE',
        label: 'Nháy mắt mật báo đổ vấy cho đồng bọn cùng phòng',
        hint: 'Thoát phạt + nhận 60 Funds thưởng ngầm (mang cờ Snitch); những người không chỉ điểm hứng +1 vi phạm & −12 Tinh thần.',
      },
    ],
  },
  DILEMMA_BLOOD_DEBT: {
    id: 'DILEMMA_BLOOD_DEBT',
    kicker: 'BIẾN CỐ CẢ BUỒNG · LUẬT RỪNG KHU GIAM (BỎ PHIẾU KÍN)',
    title: 'Đại bàng khu khóa cửa nhà tắm đòi cắt phế máu',
    description:
      'Băng cầm đầu dãy giam chặn kín lối ra sân, ép buồng của các ngươi phải gom đủ tiền bảo kê tháng này, nếu thiếu sẽ tính sổ bằng tuýp sắt ngay trong đêm.',
    options: [
      {
        id: 'CONTRIBUTE_POOL',
        label: 'Bỏ 50 Funds vào quỹ chung mua bình yên cho buồng',
        hint: '−50 Funds, +6 Uy tín. Cần toàn bộ (hoặc ≥ 2/3 buồng) cùng góp để thoát đòn thanh trừng.',
      },
      {
        id: 'FREE_RIDE',
        label: 'Giấu nhẹm tiền riêng, mặc kệ đứa khác gánh',
        hint: 'Giữ được tiền nếu đồng bọn gánh đủ, nhưng nếu hụt quỹ thì cả buồng bị đánh nhừ tử (−15 Sức khỏe, −8 Uy tín).',
      },
      {
        id: 'FIGHT_BACK',
        label: 'Bẻ chân ghế sắt khô máu bật lại băng đại bàng',
        hint: 'Nếu ≥ 2 người cùng bật lại: đánh tan đám đòi nợ (+18 Uy tín, −10 SK). Nếu lẻ loi 1 mình: ăn đòn chí mạng (−24 SK)!',
      },
    ],
  },
  DILEMMA_RIOT_CELL: {
    id: 'DILEMMA_RIOT_CELL',
    kicker: 'BIẾN CỐ CẢ BUỒNG · BẠO LOẠN KHÓI LỬA (BỎ PHIẾU KÍN)',
    title: 'Chốt điện bung khóa giữa biển lửa và hơi cay',
    description:
      'Hệ thống khóa điện tử chập cháy khi dãy bên cạnh nổi loạn đốt nệm. Hơi cay cay xè tràn qua hành lang, cửa sắt buồng bật mở không người canh giữ suốt 20 phút hỗn loạn.',
    options: [
      {
        id: 'BARRICADE',
        label: 'Chèn chặt cửa buồng, dấp khăn ướt bảo vệ nhau',
        hint: '−4 Sức khỏe, +8 Cải tạo, +5 Tinh thần (nếu ≥ 2 người cùng giữ cửa được giám thị ghi công thêm +4 Cải tạo).',
      },
      {
        id: 'LOOT_COMMISSARY',
        label: 'Lao ra khói lửa hôi của kho căng-tin bị đập vỡ',
        hint: '+110 Funds, −14 Sức khỏe, −10 Cải tạo, +1 vi phạm.',
      },
      {
        id: 'SETTLE_SCORE',
        label: 'Thừa nước đục cầm dao tự chế đi thanh trừng kẻ thù',
        hint: '+20 Uy tín, −18 Sức khỏe, −15 Cải tạo, +1 vi phạm.',
      },
    ],
  },
  DILEMMA_ESCAPE_PACT: {
    id: 'DILEMMA_ESCAPE_PACT',
    kicker: 'BIẾN CỐ ĐỈNH ĐIỂM · ĐÀO TẨU HAY PHẢN BỘI (BỎ PHIẾU KÍN)',
    title: '15 phút mất điện trước nắp cống thoát nước mưa bão',
    description:
      'Sấm sét đánh sập trạm biến áp phía tây. Lưới thép đường ống thoát nước sau xưởng giặt đã bị cưa đứt hai mối hàn. Đây là cơ hội sinh tử để đào tẩu khỏi địa ngục này — hoặc biến xác đồng bọn thành tấm vé ân xá hợp pháp cho riêng mình!',
    options: [
      {
        id: 'JOIN_BREAKOUT',
        label: 'Lao xuống đường hầm vượt ngục cùng đồng bọn',
        hint: 'Cả nhóm cùng đi (không ai mật báo): 55% trốn thoát thành công! Nếu có kẻ mật báo: bị phục kích bắn gục tại chỗ (+18 tháng án, −35 SK)!',
      },
      {
        id: 'STAY_CLEAN',
        label: 'Nằm lại trên giường, không vượt ngục nhưng giữ kín bí mật',
        hint: '+6 Cải tạo, +4 Tinh thần; những ai chọn vượt ngục vẫn đi với tỉ lệ cơ bản 30%.',
      },
      {
        id: 'RAT_OUT_ESCAPE',
        label: 'Bấm chuông mật báo giám thị bắt sống đồng bọn đang chui hầm!',
        hint: 'Nếu bắt được đồng bọn vượt ngục: bạn được GIẢM NGAY 35% ÁN + thưởng 180 Funds! (Nếu không ai đi: bị phạt −8 CT vì báo tin giả).',
      },
    ],
  },
}

export function getMpDilemmaTemplate(id: MpDilemmaId): MpDilemmaTemplate {
  return MP_DILEMMA_TEMPLATES[id]
}

export function selectActiveMpDilemma(
  roomSeed: string,
  currentMonth: number,
  interrogationResolved: boolean,
): MpDilemmaTemplate | null {
  if (currentMonth === 0 && !interrogationResolved) {
    return MP_DILEMMA_TEMPLATES.DILEMMA_INTERROGATION_00
  }
  if (currentMonth > 0 && currentMonth % 4 === 0) {
    const pool: MpDilemmaId[] =
      currentMonth >= 16
        ? ['DILEMMA_SHAKEDOWN', 'DILEMMA_BLOOD_DEBT', 'DILEMMA_RIOT_CELL', 'DILEMMA_ESCAPE_PACT']
        : ['DILEMMA_SHAKEDOWN', 'DILEMMA_BLOOD_DEBT', 'DILEMMA_RIOT_CELL']
    const idx = hashSeedToUint32(`${roomSeed}:dilemma:${currentMonth}`) % pool.length
    return MP_DILEMMA_TEMPLATES[pool[idx]!]
  }
  return null
}

export function resolveSharedMpDilemma(
  dilemmaId: MpDilemmaId,
  month: number,
  entries: Array<{ state: MpGameState; choiceId: string }>,
): { states: Map<string, MpGameState>; roomAlert: string } {
  const states = new Map<string, MpGameState>()
  const cloned = entries.map(e => ({ state: structuredClone(e.state), choiceId: e.choiceId }))
  let roomAlert = ''

  if (dilemmaId === 'DILEMMA_INTERROGATION_00') {
    const snitches = cloned.filter(e => e.choiceId === 'SNITCH')
    const silents = cloned.filter(e => e.choiceId !== 'SNITCH')

    if (snitches.length === 0) {
      roomAlert = 'Phòng hỏi cung khép lại: Không một ai hé răng phản bội. Tình nghĩa đồng phạm nguyên vẹn bước vào Tháng 1!'
      for (const { state } of cloned) {
        addSuppressedStat(state.player.stats, { respect: 8, sanity: 6 })
        pushMpLog(state, 0, 'Hỏi cung Tháng 0', 'Cả nhóm giữ im lặng tuyệt đối (+8 Uy tín, +6 Tinh thần).')
      }
    } else if (silents.length === 0) {
      roomAlert = 'Cú lừa phòng hỏi cung: TẤT CẢ đều ký giấy đổ tội cho nhau! Công tố hủy ưu đãi, cả bọn bị tăng 10% mức án!'
      for (const { state } of cloned) {
        const extra = Math.max(4, Math.round(state.player.sentenceTotal * 0.1))
        increaseMpSentenceMonths(state.player, extra)
        state.player.flags.isSnitch = true
        addUniqueTag(state.player.consequenceTags, 'BETRAYER')
        addSuppressedStat(state.player.stats, { respect: -12, sanity: -10 })
        pushMpLog(state, 0, 'Hỏi cung sụp đổ', `Ai cũng bán đứng nhau — bị cộng thêm ${extra} tháng án phạt!`)
      }
    } else {
      roomAlert = `Cáo trạng mật: Có ${snitches.length} kẻ trong phòng đã ký mật ước bán đứng đồng bọn để giảm án! Danh tính nhân chứng bị niêm phong.`
      for (const { state, choiceId } of cloned) {
        if (choiceId === 'SNITCH') {
          const cut = reduceMpSentencePercent(state.player, 20)
          state.player.flags.isSnitch = true
          addUniqueTag(state.player.consequenceTags, 'BETRAYER')
          addSuppressedStat(state.player.stats, { funds: 120, sanity: -10 })
          pushMpLog(
            state,
            0,
            'Mật ước đẫm máu (Bí mật)',
            `Bạn bán đứng đồng bọn: giảm ${cut} tháng án, +120 Funds lưu ký. Đừng để chúng phát hiện!`,
          )
        } else {
          const extra = Math.max(6, Math.round(state.player.sentenceTotal * 0.15))
          increaseMpSentenceMonths(state.player, extra)
          addSuppressedStat(state.player.stats, { sanity: -15, respect: 6 })
          pushMpLog(
            state,
            0,
            'Bị đồng phạm đâm sau lưng',
            `Lời khai mật của kẻ phản bội trong phòng khiến bạn bị cộng thêm ${extra} tháng tù!`,
          )
        }
      }
    }

    for (const { state } of cloned) {
      state.interrogationResolved = true
      state.dilemmaChoice = null
      state.lastRoomAlert = roomAlert
      states.set(state.player.id, state)
    }
    return { states, roomAlert }
  }

  if (dilemmaId === 'DILEMMA_SHAKEDOWN') {
    const takers = cloned.filter(e => e.choiceId === 'TAKE_FALL')
    const framers = cloned.filter(e => e.choiceId === 'FRAME_CELLMATE')

    if (framers.length > 0) {
      roomAlert = `Khám buồng Tháng ${month}: Có kẻ trong phòng đã nháy mắt chỉ điểm để nhận thưởng ngầm, đẩy tai họa kỷ luật sang đồng bọn!`
      for (const { state, choiceId } of cloned) {
        if (choiceId === 'FRAME_CELLMATE') {
          state.player.flags.isSnitch = true
          addUniqueTag(state.player.consequenceTags, 'BETRAYER')
          addSuppressedStat(state.player.stats, { funds: 60, sanity: -6 })
          pushMpLog(state, month, 'Đổ vấy thành công (Bí mật)', 'Bạn chỉ điểm gài đồng bọn để nhận +60 Funds và giữ sạch kỷ luật.')
        } else {
          addMpStrike(state.player, 1)
          addSuppressedStat(state.player.stats, { sanity: -12, rehab: -6, health: -6 })
          pushMpLog(state, month, 'Bị gài bẫy khi khám buồng', 'Kẻ nội gián trong buồng đổ vấy khiến bạn hứng +1 vi phạm và đòn roi.')
        }
      }
    } else if (takers.length > 0) {
      roomAlert = `Khám buồng Tháng ${month}: Đã có ${takers.length} người đứng ra gánh trọn kỷ luật biệt giam để bảo toàn hồ sơ cho cả buồng!`
      for (const { state, choiceId } of cloned) {
        if (choiceId === 'TAKE_FALL') {
          addMpStrike(state.player, 2)
          addSuppressedStat(state.player.stats, { health: -8, respect: 22, sanity: 4 })
          pushMpLog(state, month, 'Gánh tội thay anh em', 'Bạn bước xuống hầm biệt giam với +22 Uy tín vang dội cả phân khu.')
        } else {
          addSuppressedStat(state.player.stats, { sanity: 8, rehab: 4 })
          pushMpLog(state, month, 'Thoát nạn lục soát', 'Đồng bọn cùng phòng đã đứng ra chịu phạt thay cho bạn.')
        }
      }
    } else {
      roomAlert = `Khám buồng Tháng ${month}: Không ai mở miệng — đội cơ động phạt đòn tập thể toàn bộ buồng giam!`
      for (const { state } of cloned) {
        addSuppressedStat(state.player.stats, { health: -8, sanity: -10, rehab: -5 })
        pushMpLog(state, month, 'Kỷ luật tập thể', 'Cả buồng im lặng chịu phạt úp mặt vào tường xi măng suốt đêm.')
      }
    }
  } else if (dilemmaId === 'DILEMMA_BLOOD_DEBT') {
    const contributors = cloned.filter(e => e.choiceId === 'CONTRIBUTE_POOL')
    const fighters = cloned.filter(e => e.choiceId === 'FIGHT_BACK')
    const neededContributors = Math.max(1, Math.ceil((cloned.length * 2) / 3))

    if (fighters.length >= 2) {
      roomAlert = `Nợ máu Tháng ${month}: ${fighters.length} anh em cầm chân ghế sắt đánh bật băng đại bàng khỏi cửa buồng!`
      for (const { state, choiceId } of cloned) {
        if (choiceId === 'FIGHT_BACK') {
          addSuppressedStat(state.player.stats, { health: -10, respect: 18, sanity: 6 })
          pushMpLog(state, month, 'Đánh bật đại bàng', 'Cả bọn sát cánh đẫm máu giữ vững lãnh địa buồng giam (+18 Uy tín).')
        } else {
          addSuppressedStat(state.player.stats, { respect: -4, sanity: 2 })
          pushMpLog(state, month, 'Núp sau lưng đồng bọn', 'Bạn thoát nạn nhờ đồng bọn đổ máu đánh đuổi bọn đòi nợ.')
        }
      }
    } else if (contributors.length >= neededContributors) {
      roomAlert = `Nợ máu Tháng ${month}: Quỹ bảo kê gom đủ (${contributors.length}/${cloned.length} người góp) — buồng giam tạm qua đêm yên ổn.`
      for (const { state, choiceId } of cloned) {
        if (choiceId === 'CONTRIBUTE_POOL') {
          addSuppressedStat(state.player.stats, { funds: -50, respect: 6, sanity: 4 })
          pushMpLog(state, month, 'Góp tiền bảo vệ buồng', 'Bạn chi 50 Funds giữ yên ổn cho cả phòng.')
        } else if (choiceId === 'FIGHT_BACK') {
          addSuppressedStat(state.player.stats, { health: -24, respect: 12, sanity: -6 })
          pushMpLog(state, month, 'Đơn độc liều mạng', 'Bạn lao lên một mình trong khi phòng nộp tiền nên bị đánh nhừ tử (−24 SK).')
        } else {
          addSuppressedStat(state.player.stats, { respect: -6 })
          pushMpLog(state, month, 'Ăn theo tiền đồng bọn', 'Bạn giấu nhẹm tiền riêng, để bạn cùng buồng gánh hộ tiền bảo kê.')
        }
      }
    } else {
      roomAlert = `Nợ máu Tháng ${month}: Hụt quỹ bảo kê vì có kẻ trốn đóng tiền — băng đại bàng ập vào đánh nhừ tử cả buồng!`
      for (const { state, choiceId } of cloned) {
        if (choiceId === 'CONTRIBUTE_POOL') {
          addSuppressedStat(state.player.stats, { funds: -50, health: -12, sanity: -10 })
          pushMpLog(state, month, 'Mất tiền vẫn ăn đòn', 'Bạn đã góp 50 Funds nhưng đồng bọn xù tiền khiến cả phòng vẫn bị thanh trừng.')
        } else if (choiceId === 'FIGHT_BACK') {
          addSuppressedStat(state.player.stats, { health: -24, respect: 12, sanity: -6 })
          pushMpLog(state, month, 'Đơn độc chống trả', 'Không ai yểm trợ — bạn gục xuống vũng máu nhưng giữ được khí phách.')
        } else {
          addSuppressedStat(state.player.stats, { health: -15, respect: -8, sanity: -8 })
          pushMpLog(state, month, 'Trả giá vì xù tiền', 'Giấu tiền bất thành, bạn hứng trọn trận đòn hội đồng trong nhà tắm.')
        }
      }
    }
  } else if (dilemmaId === 'DILEMMA_RIOT_CELL') {
    const defenders = cloned.filter(e => e.choiceId === 'BARRICADE')
    roomAlert = `Bạo loạn Tháng ${month}: Khói cay tan dần — ${defenders.length}/${cloned.length} người giữ buồng, những kẻ khác lao vào hỗn loạn đêm đen.`
    for (const { state, choiceId } of cloned) {
      if (choiceId === 'BARRICADE') {
        const bonusRehab = defenders.length >= 2 ? 12 : 8
        addSuppressedStat(state.player.stats, { health: -4, rehab: bonusRehab, sanity: 5 })
        pushMpLog(state, month, 'Cố thủ qua cơn bạo loạn', `Giữ chặt then cửa qua đêm khói lửa (+${bonusRehab} Cải tạo).`)
      } else if (choiceId === 'LOOT_COMMISSARY') {
        addMpStrike(state.player, 1)
        addSuppressedStat(state.player.stats, { funds: 110, health: -14, rehab: -10 })
        pushMpLog(state, month, 'Hôi của giữa biển lửa', 'Bạn vơ vét kho căng-tin kiếm +110 Funds nhưng dính dùi cui và +1 vi phạm.')
      } else {
        addMpStrike(state.player, 1)
        addSuppressedStat(state.player.stats, { respect: 20, health: -18, rehab: -15 })
        pushMpLog(state, month, 'Đâm lén giữa khói hơi cay', 'Bạn thanh trừng kẻ ngáng đường (+20 Uy tín) giữa tiếng còi báo động.')
      }
    }
  } else if (dilemmaId === 'DILEMMA_ESCAPE_PACT') {
    const runners = cloned.filter(e => e.choiceId === 'JOIN_BREAKOUT')
    const rats = cloned.filter(e => e.choiceId === 'RAT_OUT_ESCAPE')

    if (rats.length > 0 && runners.length > 0) {
      roomAlert = `Đêm đào tẩu Tháng ${month} ĐẪM MÁU: Có kẻ trong phòng đã bấm chuông mật báo! Đèn pha và súng phục kích bắn gục nhóm vượt ngục ngay miệng cống!`
      for (const { state, choiceId } of cloned) {
        if (choiceId === 'RAT_OUT_ESCAPE') {
          const cut = reduceMpSentencePercent(state.player, 35)
          state.player.flags.isSnitch = true
          addUniqueTag(state.player.consequenceTags, 'BETRAYER')
          addSuppressedStat(state.player.stats, { funds: 180, rehab: 15, sanity: -8 })
          if (state.player.sentenceRemaining === 0) {
            state.player.status = 'released'
            state.phase = 'POST_RELEASE'
          }
          pushMpLog(
            state,
            month,
            'Bán xác đồng bọn lấy ân xá (Bí mật)',
            `Tin mật báo của bạn giúp bắt sống nhóm vượt ngục — bạn được giảm ${cut} tháng án và thưởng +180 Funds!`,
          )
        } else if (choiceId === 'JOIN_BREAKOUT') {
          addSuppressedStat(state.player.stats, { health: -35, sanity: -20, rehab: -15 })
          addMpStrike(state.player, 2)
          state.player.flags.solitaryMonths += 2
          increaseMpSentenceMonths(state.player, 18)
          if (state.player.stats.health <= 0) {
            state.player.stats.health = 0
            state.player.status = 'deceased'
          }
          pushMpLog(
            state,
            month,
            'Bị bán đứng ngay miệng hầm!',
            'Đèn pha rọi thẳng vào mặt bạn dưới cống ngầm — kẻ phản bội trong phòng đã nộp mạng bạn (+18 tháng án, −35 SK)!',
          )
        } else {
          addSuppressedStat(state.player.stats, { sanity: -4, rehab: 6 })
          pushMpLog(state, month, 'Đêm phục kích kinh hoàng', 'Bạn nằm trên giường nghe tiếng súng trấn áp nhóm đồng bọn dưới hầm.')
        }
      }
    } else if (runners.length > 0) {
      const allJoined = runners.length === cloned.length && cloned.length >= 2
      const chance = allJoined ? 0.55 : 0.3
      let escapedCount = 0
      for (const { state, choiceId } of cloned) {
        if (choiceId === 'JOIN_BREAKOUT') {
          const rolled = nextMpRng(state.rngState)
          state.rngState = rolled.nextState
          if (rolled.value < chance) {
            state.player.status = 'escaped'
            escapedCount++
            pushMpLog(state, month, 'VƯỢT NGỤC THÀNH CÔNG!', 'Bạn cắt lưới thép lao qua màn mưa đêm trốn thoát khỏi nhà tù!')
          } else {
            addSuppressedStat(state.player.stats, { health: -28, sanity: -12, rehab: -12 })
            addMpStrike(state.player, 2)
            increaseMpSentenceMonths(state.player, 12)
            if (state.player.stats.health <= 0) {
              state.player.stats.health = 0
              state.player.status = 'deceased'
            }
            pushMpLog(state, month, 'Vượt ngục thất bại', 'Chó nghiệp vụ khóa chặt hàng rào ngoài — bạn bị kéo về xà lim (+12 tháng án).')
          }
        } else {
          addSuppressedStat(state.player.stats, { rehab: 6, sanity: 4 })
          pushMpLog(state, month, 'Giữ kín bí mật đêm mưa', 'Bạn nằm yên trên giường giữ lời hứa không hé răng về đường hầm.')
        }
      }
      roomAlert = `Đêm đào tẩu Tháng ${month}: ${runners.length} người lao xuống ống thoát nước — ${escapedCount} kẻ biến mất vào màn mưa đêm!`
    } else {
      roomAlert = `Đêm mưa bão Tháng ${month}: Nắp cống khép lại — không ai liều mạng chui xuống đường hầm.`
      for (const { state, choiceId } of cloned) {
        if (choiceId === 'RAT_OUT_ESCAPE') {
          addSuppressedStat(state.player.stats, { rehab: -8, sanity: -10 })
          pushMpLog(state, month, 'Báo tin giả bẽ mặt', 'Bạn mật báo có người vượt ngục nhưng cả phòng đều nằm ngủ — quản giáo phạt bạn vì hoang báo!')
        } else {
          addSuppressedStat(state.player.stats, { rehab: 6, sanity: 4 })
          pushMpLog(state, month, 'Đêm bình yên hiếm hoi', 'Cả buồng chọn an toàn chờ ngày mãn hạn.')
        }
      }
    }
  }

  for (const { state } of cloned) {
    state.dilemmaMonthResolved = month
    state.dilemmaChoice = null
    state.lastRoomAlert = roomAlert
    states.set(state.player.id, state)
  }
  return { states, roomAlert }
}

export function applyMpInmateTransfer(
  actorPrev: MpGameState,
  targetPrev: MpGameState,
  action: MpTransferAction,
  roomMonth: number,
): { actor: MpGameState; target: MpGameState; summary: string } {
  const actor = structuredClone(actorPrev)
  const target = structuredClone(targetPrev)

  const messages: Record<MpTransferAction, [string, string]> = {
    GIFT_FUNDS: [`Nhớ khoản tiền bạn đã chia, ${target.player.name} để dành cho bạn một chỗ lúc điểm danh.`, `Khoản tiền ${actor.player.name} chia tháng trước giúp bạn bớt lo khi đến lượt mua đồ.`],
    SMUGGLE_MEDS: [`${target.player.name} gặp bạn ở sân trại và nhắc lại lần bạn chia thuốc.`, `Khi gặp lại ${actor.player.name}, bạn vẫn nhớ lần được chia thuốc tháng trước.`],
    EXTORT_CELLMATE: [`Từ sau vụ ép nộp tiền, ${target.player.name} thường tránh chỗ bạn ngồi.`, `Sau lần bị ép nộp tiền, bạn giữ khoảng cách với ${actor.player.name}.`],
  }
  const [sent, received] = messages[action]
  actor.transferMemories = [...(actor.transferMemories ?? []), { month: roomMonth, text: sent }]
  target.transferMemories = [...(target.transferMemories ?? []), { month: roomMonth, text: received }]

  if (action === 'GIFT_FUNDS') {
    addSuppressedStat(actor.player.stats, { funds: -40, respect: 3 })
    addSuppressedStat(target.player.stats, { funds: 35, sanity: 3 })
    pushMpLog(actor, roomMonth, 'Tuồn tiền nội bộ', `Bạn lén chuyển cho ${target.player.name} 35 Funds (mất 5 phế ngầm).`)
    pushMpLog(target, roomMonth, 'Tiếp tế từ bạn cùng buồng', `${actor.player.name} lén nhét cho bạn +35 Funds dưới nệm.`)
    actor.transferMonth = roomMonth
    return { actor, target, summary: `Đã chuyển lén 35 Funds cho ${target.player.name}.` }
  }

  if (action === 'SMUGGLE_MEDS') {
    addSuppressedStat(actor.player.stats, { funds: -45, respect: 5 })
    addSuppressedStat(target.player.stats, { health: 12, sanity: 4 })
    pushMpLog(actor, roomMonth, 'Cứu thuốc bạn tù', `Bạn chi 45 Funds mua kháng sinh lậu cứu ${target.player.name}.`)
    pushMpLog(target, roomMonth, 'Thuốc cấp cứu ngầm', `${actor.player.name} chia thuốc lậu giúp bạn hồi +12 Sức khỏe.`)
    actor.transferMonth = roomMonth
    return { actor, target, summary: `Đã tuồn thuốc hồi +12 Sức khỏe cho ${target.player.name}.` }
  }

  // EXTORT_CELLMATE
  addSuppressedStat(actor.player.stats, { funds: 30, respect: 4, rehab: -4 })
  addSuppressedStat(target.player.stats, { funds: -30, sanity: -8, respect: -3 })
  pushMpLog(actor, roomMonth, 'Trấn lột cùng buồng', `Bạn ép ${target.player.name} nộp 30 Funds tiền bảo kê chỗ ngủ.`)
  pushMpLog(target, roomMonth, 'Bị bạn cùng buồng chèn ép', `${actor.player.name} dùng số má trấn lột của bạn 30 Funds!`)
  actor.transferMonth = roomMonth
  return { actor, target, summary: `Đã trấn lột 30 Funds từ ${target.player.name}.` }
}

export function applyMpOutsideAction(
  actorPrev: MpGameState,
  activePrevs: MpGameState[],
  targetPlayerId: string | null,
  action: MpOutsideAction,
  roomMonth: number,
): { actor: MpGameState; updatedActives: Map<string, MpGameState>; roomAlert: string } {
  const actor = structuredClone(actorPrev)
  const updatedActives = new Map<string, MpGameState>()
  for (const st of activePrevs) updatedActives.set(st.player.id, structuredClone(st))
  actor.outsideActionMonth = roomMonth

  if (action === 'RAID_STASH') {
    addSuppressedStat(actor.player.stats, { funds: 150, respect: -15 })
    const alert = `Tin dữ từ ngoài song sắt: ${actor.player.name} vừa ra ngoài đã đào trộm sạch quỹ đen chung rồi cắt đứt liên lạc!`
    pushMpLog(actor, roomMonth, 'Độc chiếm quỹ đen', 'Bạn cuỗm trọn +150 Funds từ bãi giấu chung mặc xác đồng bọn còn trong tù.')
    for (const st of updatedActives.values()) {
      addSuppressedStat(st.player.stats, { sanity: -14, funds: -25 })
      st.lastRoomAlert = alert
      pushMpLog(st, roomMonth, 'Bị đồng phạm ngoài đời cuỗm quỹ', `${actor.player.name} đã vét sạch chỗ giấu tiền chung (−25 Funds, −14 Tinh thần)!`)
    }
    actor.lastRoomAlert = alert
    return { actor, updatedActives, roomAlert: alert }
  }

  const target = targetPlayerId ? updatedActives.get(targetPlayerId) : undefined
  if (!target) throw new Error('Target inmate not found')

  if (action === 'SEND_CARE_PACK') {
    addSuppressedStat(actor.player.stats, { funds: -30, sanity: 5 })
    addSuppressedStat(target.player.stats, { funds: 45, sanity: 8 })
    const alert = `Hậu phương đồng phạm: ${actor.player.name} từ bên ngoài gửi bưu phẩm tiếp tế vào buồng cho ${target.player.name}.`
    pushMpLog(actor, roomMonth, 'Gửi quà tiếp tế vào trại', `Bạn chi 30 Funds gửi gói đồ và +45 Funds lưu ký tiếp sức cho ${target.player.name}.`)
    pushMpLog(target, roomMonth, 'Quà nghĩa khí từ ngoài cổng trại', `${actor.player.name} không quên anh em — gửi vào cho bạn +45 Funds và +8 Tinh thần!`)
    target.lastRoomAlert = alert
    actor.lastRoomAlert = alert
    return { actor, updatedActives, roomAlert: alert }
  }

  // SMUGGLE_CONTRABAND
  const rolled = nextMpRng(actor.rngState)
  actor.rngState = rolled.nextState
  if (rolled.value < 0.7) {
    addSuppressedStat(target.player.stats, { funds: 90, respect: 6, rehab: -5 })
    const alert = `Đường dây vượt tường rào: Kiện hàng lậu từ bên ngoài đã lọt trót lọt vào tay ${target.player.name}!`
    pushMpLog(actor, roomMonth, 'Tuồn hàng lậu trót lọt', `Chuyến hàng ngầm của bạn giúp ${target.player.name} kiếm +90 Funds.`)
    pushMpLog(target, roomMonth, 'Nhận hàng lậu từ đồng phạm cũ', `${actor.player.name} tuồn hàng qua tường rào cho bạn (+90 Funds, +6 Uy tín).`)
    target.lastRoomAlert = alert
    actor.lastRoomAlert = alert
    return { actor, updatedActives, roomAlert: alert }
  }

  addMpStrike(target.player, 1)
  addSuppressedStat(target.player.stats, { sanity: -8, rehab: -6 })
  const alert = `Bể mánh tuồn hàng: Chó nghiệp vụ đánh hơi được gói hàng lậu gửi từ bên ngoài cho ${target.player.name}!`
  pushMpLog(actor, roomMonth, 'Chuyến hàng lậu bị tóm', `Gói hàng gửi vào cho ${target.player.name} bị an ninh cổng trại chặn bắt.`)
  pushMpLog(target, roomMonth, 'Liên lụy vì hàng lậu ngoài gửi vào', `Gói hàng lậu ${actor.player.name} gửi vào bị lộ khiến bạn dính +1 vi phạm!`)
  target.lastRoomAlert = alert
  actor.lastRoomAlert = alert
  return { actor, updatedActives, roomAlert: alert }
}
