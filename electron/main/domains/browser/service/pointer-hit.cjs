// Shared by the serialized DOM probe and native accessibility quads.
function* pointerPositions(width, height, clipped) {
  yield [.5, .5];
  yield* [[.2, .2], [.8, .2], [.2, .8], [.8, .8]];
  // Overlay scrollbars can cover most of a clipped control without changing
  // clientWidth/clientHeight. Check the inner edges, always with a hit test.
  if (clipped && width > 2 && height > 2) {
    yield [1 / width, .5];
    yield [1 - 1 / width, .5];
    yield [.5, 1 / height];
    yield [.5, 1 - 1 / height];
  }
}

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
