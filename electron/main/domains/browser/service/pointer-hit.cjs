// Probe the center first, then the inner corners of the same target. Coordinates
// are fractions so transformed AX quads and DOM boxes share the same strategy.
const pointerPositions = [[.5, .5], [.2, .2], [.8, .2], [.2, .8], [.8, .8]];

// Serialized into the guest. Some select widgets place their visible value over
// the input. Only accept that value within the same single-input trigger.
function isComboValue(target, hit) {
  if (!hit) return false;
  let input = target;
  if (target.matches('img') && target.closest('.ant-select-arrow, .rc-select-arrow')) {
    const root = target.closest('.ant-select, .rc-select');
    if (!root || root.querySelectorAll('input[role="combobox"]').length !== 1) return false;
    input = root.querySelector('input[role="combobox"]');
    if (input.matches(':disabled') || input.closest('[aria-disabled="true"], [inert]')) return false;
    if (hit === input) return true;
  }
  if (!input.matches('input[role="combobox"]')) return false;
  const trigger = input.closest('.el-select__wrapper, .ant-select-selector, .rc-select-selector');
  if (!trigger || trigger.querySelectorAll('input[role="combobox"]').length !== 1) return false;
  const value = hit.closest('.el-select__placeholder, .ant-select-selection-item, .ant-select-selection-placeholder, .rc-select-selection-item, .rc-select-selection-placeholder');
  return Boolean(value && trigger.contains(value)
    && !hit.closest('button, a, input, [role="button"], [role="option"], [inert], [aria-disabled="true"], [tabindex]'));
}

module.exports = { pointerPositions, isComboValue };
