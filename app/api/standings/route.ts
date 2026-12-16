import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const season = searchParams.get('season') || null
    const league = searchParams.get('league') || null
    const playoffCountParam = searchParams.get('playoffCount')

    // Build game filter — regular season only (exclude playoff markers 97/98/99)
    const gameWhere: Record<string, unknown> = { played: true, week: { lt: 90 } }
    if (season) gameWhere.season = season
    if (league) gameWhere.league = league

    const teams = await prisma.team.findMany({
      where: league ? { league } : {},
      take: 200,
      include: {
        homeGames: {
          where: gameWhere as any,
          select: { homeScore: true, awayScore: true, date: true, forfeit: true, label: true, awayTeamId: true },
          orderBy: { date: 'asc' },
          take: 500,
        },
        awayGames: {
          where: gameWhere as any,
          select: { homeScore: true, awayScore: true, date: true, forfeit: true, label: true, homeTeamId: true },
          orderBy: { date: 'asc' },
          take: 500,
        },
      },
    })

    const standings = teams
      .map((team) => {
        let wins = 0
        let losses = 0
        let pointsFor = 0
        let pointsAgainst = 0
        const gameResults: { result: string; date: Date }[] = []
        const h2h: Record<string, number> = {} // opponentId -> wins vs that opponent

        team.homeGames.forEach((g) => {
          if (g.homeScore !== null && g.awayScore !== null) {
            if (g.forfeit && g.label === 'no-credit') {
              // Only the forfeiting team (lower score) gets a loss; opponent gets nothing
              if (g.homeScore < g.awayScore) {
                losses++
                gameResults.push({ result: 'L', date: g.date })
              }
              return
            }
            pointsFor += g.homeScore
            pointsAgainst += g.awayScore
            const won = g.homeScore > g.awayScore
            gameResults.push({ result: won ? 'W' : 'L', date: g.date })
            if (won) { wins++; h2h[g.awayTeamId] = (h2h[g.awayTeamId] ?? 0) + 1 }
            else losses++
          }
        })

        team.awayGames.forEach((g) => {
          if (g.homeScore !== null && g.awayScore !== null) {
            if (g.forfeit && g.label === 'no-credit') {
              // Only the forfeiting team (lower score) gets a loss; opponent gets nothing
              if (g.awayScore < g.homeScore) {
                losses++
                gameResults.push({ result: 'L', date: g.date })
              }
              return
            }
            pointsFor += g.awayScore
            pointsAgainst += g.homeScore
            const won = g.awayScore > g.homeScore
            gameResults.push({ result: won ? 'W' : 'L', date: g.date })
            if (won) { wins++; h2h[g.homeTeamId] = (h2h[g.homeTeamId] ?? 0) + 1 }
            else losses++
          }
        })

        if (wins === 0 && losses === 0) return null

        // Streak from last 5
        gameResults.sort((a, b) => a.date.getTime() - b.date.getTime())
        const recent = gameResults.slice(-5).map(r => r.result)
        let streak = 0
        let streakType = ''
        if (recent.length > 0) {
          const last = recent[recent.length - 1]
          streak = 1
          for (let i = recent.length - 2; i >= 0; i--) {
            if (recent[i] === last) streak++
            else break
          }
          streakType = last
        }

        const gamesPlayed = wins + losses
        const pct = gamesPlayed > 0 ? (wins / gamesPlayed).toFixed(3) : '.000'

        return {
          teamId: team.id,
          teamName: team.name,
          teamSlug: team.slug,
          teamColor: team.color,
          teamLogo: team.logo ?? null,
          league: team.league,
          wins,
          losses,
          gamesPlayed,
          pct,
          pointsFor,
          pointsAgainst,
          diff: pointsFor - pointsAgainst,
          streak: streak > 0 ? `${streakType}${streak}` : '-',
          last5: recent.join(''),
          h2h,
        }
      })
      .filter(Boolean)

    standings.sort((a, b) => {
      const pctDiff = parseFloat(b!.pct) - parseFloat(a!.pct)
      if (pctDiff !== 0) return pctDiff
      // Head-to-head tiebreaker: wins vs opponent
      const aWinsVsB = a!.h2h[b!.teamId] ?? 0
      const bWinsVsA = b!.h2h[a!.teamId] ?? 0
      if (aWinsVsB !== bWinsVsA) return bWinsVsA - aWinsVsB
      return b!.diff - a!.diff
    })

    // Find teams that actually appeared in playoff games for this season
    let playoffTeamIds: string[] = []
    if (season) {
      const playoffCount = playoffCountParam ? parseInt(playoffCountParam, 10) : null
      if (playoffCount !== null && playoffCount > 0) {
        // Use top N teams from sorted standings as playoff qualifiers
        playoffTeamIds = standings.slice(0, playoffCount).map(t => t!.teamId)
      } else {
        const playoffGames = await prisma.game.findMany({
          where: { season, week: { gte: 90 } },
          select: { homeTeamId: true, awayTeamId: true },
          take: 200,
        })
        const ids = new Set<string>()
        playoffGames.forEach(g => { ids.add(g.homeTeamId); ids.add(g.awayTeamId) })
        playoffTeamIds = [...ids]
      }
    }

    return NextResponse.json({ standings, playoffTeamIds })
  } catch (error) {
    console.error('Standings GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch standings' }, { status: 500 })
  }
}
