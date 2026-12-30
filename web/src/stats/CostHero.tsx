import { Tooltip } from '../ui/Tooltip'
import { costUnit, ESTIMATE_NOTE, formatCostAmount, NO_PRICE, type CostReading } from './format'

/**
 * A cost tile's big number (canvas 84f): the marks and `$` in the unit's own
 * size, `~` explained under the pointer. An unknown cost is words, never an
 * amount.
 */
export function CostHero({ cost, className, unitClassName }: {
  cost: CostReading
  /** The tile's own numeral. */
  className: string
  /** And its unit, whose size the words for an unknown cost take too. */
  unitClassName: string
}) {
  const unit = <span className={unitClassName}>{cost.known === false ? NO_PRICE : costUnit(cost)}</span>
  return (
    <div className={className}>
      {cost.known !== false && cost.estimated ? (
        <Tooltip title="an estimate" description={ESTIMATE_NOTE}>{unit}</Tooltip>
      ) : (
        unit
      )}
      {cost.known !== false && formatCostAmount(cost.total)}
    </div>
  )
}
