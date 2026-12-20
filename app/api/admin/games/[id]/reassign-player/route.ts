import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { checkAdminAuth } from '@/lib/auth'
import { ensureGameEventTable } from '@/lib/liveStats'

// POST { fromPlayerId, toPlayerId } — credit one player's game to another.
// Events move with the stat row so a later scorer sync can't restore the old line.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!checkAdminAuth(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const { id: gameId } = await params
    const { fromPlayerId, toPlayerId } = await request.json()
    if (!fromPlayerId || !toPlayerId || fromPlayerId === toPlayerId) {
      return NextResponse.json({ error: 'Two different player ids required' }, { status: 400 })
    }

    const [from, to, existing] = await Promise.all([
      prisma.playerGameStat.findUnique({ where: { playerId_gameId: { playerId: fromPlayerId, gameId } } }),
      prisma.player.findUnique({ where: { id: toPlayerId } }),
      prisma.playerGameStat.findUnique({ where: { playerId_gameId: { playerId: toPlayerId, gameId } } }),
    ])
    if (!from || !to) return NextResponse.json({ error: 'Stat line or player not found' }, { status: 404 })
    if (to.teamId !== from.teamId) return NextResponse.json({ error: 'Players are on different teams' }, { status: 400 })
    if (existing) return NextResponse.json({ error: 'Target player already has stats in this game' }, { status: 409 })

    await ensureGameEventTable()
    const [events] = await prisma.$transaction([
      prisma.gameEvent.updateMany({ where: { gameId, playerId: fromPlayerId }, data: { playerId: toPlayerId } }),
      prisma.playerGameStat.update({ where: { id: from.id }, data: { playerId: toPlayerId } }),
    ])
    return NextResponse.json({ movedEvents: events.count })
  } catch (error) {
    console.error('Reassign player error:', error)
    return NextResponse.json({ error: 'Failed to reassign player' }, { status: 500 })
  }
}
