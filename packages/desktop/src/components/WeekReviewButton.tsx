import { useNavigationContext } from '../contexts/NavigationContext.js'
import { Button } from './buttons/Button.js'
import { Icon } from './Icon.js'

/**
 * The Calendar's way to the weekly review (docs/plans/weekly-review.md): the
 * week of the day `day` names as it is pressed, this week for null.
 */
export function WeekReviewButton({ day }: { day: () => string | null }) {
  const { navigateToReview } = useNavigationContext()
  return (
    <Button
      className="calendar-nav-btn calendar-nav-icon calendar-nav-review"
      onClick={() => {
        navigateToReview(day())
      }}
      aria-label="Weekly review"
      title="Weekly review"
    >
      <Icon name="calendar_checkmark" size={16} />
    </Button>
  )
}
