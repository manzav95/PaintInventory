# Home usage in PostHog

Choose a PostHog project and review staff notice, access and retention before enabling. Set both Expo build variables in .env.local or the web build environment and rebuild with `npm run build:web -- --clear` whenever these settings change. Metro can otherwise reuse an earlier configuration.

    EXPO_PUBLIC_POSTHOG_KEY=<public project token>
    EXPO_PUBLIC_POSTHOG_HOST=https://us.i.posthog.com

Use https://eu.i.posthog.com for EU or your HTTPS ingestion origin for self-hosting. Never use a personal API key. Removing either setting and rebuilding disables collection. No native tracking. No events during admin preview, before login, or with Global Privacy Control or Do Not Track enabled.

Check PostHog's live events after login. Open Home, use a quick action, return and switch tabs. Expect screen_viewed, control_seen, control_clicked, screen_left, screen_hidden and screen_resumed as applicable. page_exit is a best-effort pagehide signal and includes reloads and navigation away. Browsers can terminate without sending it. visible_ms includes idle foreground time. Each screen, account or layout change starts a fresh view. A hashed username links visits and can be guessed from known names. Treat it as personal data. The ingestion server also receives network metadata.

## Home report

Run in PostHog SQL and save to a dashboard. Compare within role and layout. Standard users normally start in Inventory. A view counts once per control when at least half intersects the viewport or the control is clicked. This doesn't guarantee attention. Repeated row actions share a name. Controls with no exposures won't appear. Coverage includes sidebar destinations, quick actions, attention chips, refresh, drawer opener, overview and selected history actions. Charts, search and modal controls are outside this report.

```sql
SELECT properties.role AS user_role, properties.layout AS layout_type,
       properties.control AS button,
       uniqIf(properties.view_id, event = 'control_seen') AS views_seen,
       uniqIf(properties.view_id, event = 'control_clicked') AS views_clicked,
       countIf(event = 'control_clicked') AS clicks,
       round(100.0 * views_clicked / nullIf(views_seen, 0), 1) AS click_pct
FROM events
WHERE timestamp >= now() - INTERVAL 30 DAY
  AND properties.screen = 'home'
  AND event IN ('control_seen', 'control_clicked')
GROUP BY user_role, layout_type, button
ORDER BY views_seen DESC
```

For exits, break down page_exit by screen and compare to screen_viewed. To examine individual paths, filter screen_viewed by distinct_id and sort by timestamp. Keep rare but essential tasks accessible when reorganizing Home.
