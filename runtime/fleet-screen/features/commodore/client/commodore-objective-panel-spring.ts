/**
 * 사령관 목표 패널 전환용 해석적 임계 감쇠 스프링(`omega = 20` rad/s).
 * 공용 분할 패널 스프링(`column-split-spring.ts`)을 그대로 재노출한다.
 */

export {
  COLUMN_SPLIT_OPACITY_GAIN as OBJECTIVE_PANEL_OPACITY_GAIN,
  COLUMN_SPLIT_SPRING_OMEGA as OBJECTIVE_PANEL_SPRING_OMEGA,
  COLUMN_SPLIT_SPRING_POSITION_EPSILON as OBJECTIVE_PANEL_SPRING_POSITION_EPSILON,
  COLUMN_SPLIT_SPRING_VELOCITY_EPSILON as OBJECTIVE_PANEL_SPRING_VELOCITY_EPSILON,
  clampUnit,
  columnSplitOpacity as objectivePanelOpacity,
  evaluateCriticallyDampedSpring,
  mixScalar,
  type ColumnSplitSpringSample as ObjectivePanelSpringSample,
} from "../../../core/client/src/chrome/pane/column-split-spring.js";
