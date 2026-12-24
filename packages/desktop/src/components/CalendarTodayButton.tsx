import { useCalendarToday } from '../hooks/useCalendarToday.js'
import { Button } from './buttons/Button.js'
import { Icon } from './Icon.js'

/** The Calendar row's button in the sidebar: it goes to today's day, wherever the Calendar was left. */
export function CalendarTodayButton() {
  const { isOnToday, goToday } = useCalendarToday()
  if (isOnToday) return null
  return (
    <Button
      variant="ghost"
      size="small"
      iconOnly
      className="sidebar-item-action"
      onClick={(e) => {
        void goToday(e)
      }}
      title="Go to Today"
      aria-label="Go to Today"
    >
      <Icon name="calendar_today" size={16} />
    </Button>
  )
}
