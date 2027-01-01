// Reuse the app's own composited surface during AppKit zoom until Chromium
// has presented the new layout. Sidebar and window controls remain live.
// No screen capture, readback, NSWindow subclassing or global hooks.
#import <Cocoa/Cocoa.h>
#import <IOSurface/IOSurface.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/runtime.h>
#include <node_api.h>

static char zoomKey;

@interface WeaveZoomColumn : CALayer
@property(nonatomic, strong) IOSurface *surface;
@property(nonatomic) CGRect column;
@property(nonatomic) CGFloat initialWidth;
@property(nonatomic) BOOL split;
@end

@implementation WeaveZoomColumn
- (void)dealloc {
  [_surface decrementUseCount];
}
@end

// Only accept a local, full-size surface in a top-down layer tree. If the
// Chromium layer structure changes, leave the window entirely to AppKit.
static CALayer *presentationLayer(CALayer *root, CGSize size, CGFloat scale) {
  if ([root.contents isKindOfClass:IOSurface.class] && root.superlayer.geometryFlipped &&
      CGRectEqualToRect(root.frame, (CGRect){CGPointZero, size}) &&
      CGRectEqualToRect(root.contentsRect, CGRectMake(0, 0, 1, 1))) {
    IOSurface *surface = root.contents;
    if (surface.width == round(size.width * scale) && surface.height == round(size.height * scale))
      return root;
  }
  for (CALayer *child in root.sublayers) {
    CALayer *match = presentationLayer(child, size, scale);
    if (match) return match;
  }
  return nil;
}

// A new-size Chromium surface can still contain the previous layout. Start
// from a single known-good frame. Never feed a transition back into itself.
static WeaveZoomColumn *beginZoom(NSWindow *window, const double *layout, BOOL split) {
  CGFloat scale = window.backingScaleFactor;
  CGSize size = CGSizeMake(layout[0], layout[1]);
  CALayer *source = presentationLayer(window.contentView.layer, size, scale);
  if (!source) return nil;
  CGFloat left = layout[2];
  CGRect column = split ? CGRectMake(left, 0, layout[3] - left, size.height)
                        : CGRectMake(left, layout[3], layout[4], layout[5]);
  if (column.size.width <= 0 || column.size.height <= 0 ||
      !CGRectContainsRect((CGRect){CGPointZero, size}, column)) return nil;
  CGFloat right = CGRectGetMaxX(column);
  if (right >= size.width || (!split && (left < 1 || right > size.width - 1))) return nil;

  WeaveZoomColumn *group = [WeaveZoomColumn layer];
  group.split = split;
  group.column = column;
  group.initialWidth = size.width;
  group.surface = source.contents;
  [group.surface incrementUseCount];
  // A centered list has two flexible gutters. In split mode moveSplit
  // computes both crops for the current window frame instead.
  CGFloat edges[] = {left - 1, left, right, right + 1};
  for (int i = 0; i < (split ? 2 : 3); ++i) {
    CALayer *part = [CALayer layer];
    part.contents = group.surface;
    part.contentsScale = scale;
    if (!split) {
      part.contentsRect = CGRectMake(edges[i] / size.width, column.origin.y / size.height,
                                     (edges[i+1] - edges[i]) / size.width, column.size.height / size.height);
    }
    [group addSublayer:part];
  }
  [source.superlayer addSublayer:group];
  objc_setAssociatedObject(window, &zoomKey, group, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  return group;
}

static BOOL moveSplit(WeaveZoomColumn *group, CGSize size, CGFloat divider) {
  CGFloat left = group.column.origin.x;
  if (divider <= left || divider >= size.width) return NO;
  CGFloat seam = CGRectGetMaxX(group.column);
  CGFloat edges[] = {left, divider, size.width};
  group.frame = (CGRect){CGPointZero, size};
  for (int i = 0; i < 2; ++i) {
    CALayer *part = group.sublayers[i];
    CGFloat width = edges[i+1] - edges[i];
    CGFloat original = i == 0 ? seam - left : group.initialWidth - seam;
    // Pin both top inside corners to the same device pixel. Crop at the
    // outside edges, never at the seam, and keep the wallpaper in the image.
    CGFloat zoom = MAX(width / original, size.height / group.column.size.height);
    CGFloat crop = width / zoom;
    CGFloat x = i == 0 ? seam - crop : seam;
    part.contentsRect = CGRectMake(x / group.initialWidth, 0, crop / group.initialWidth,
                                   size.height / zoom / group.column.size.height);
    part.frame = CGRectMake(edges[i], 0, width, size.height);
  }
  return YES;
}

static void revealSplit(WeaveZoomColumn *group) {
  // Cross-dissolve only when a matching live paint is available. Never
  // animate the pane geometry back to its starting size at handoff.
  CABasicAnimation *fade = [CABasicAnimation animationWithKeyPath:@"opacity"];
  fade.fromValue = @1;
  fade.toValue = @0;
  fade.duration = .10;
  fade.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
  group.opacity = 0;
  [CATransaction setCompletionBlock:^{ [group removeFromSuperlayer]; }];
  [group addAnimation:fade forKey:@"reveal"];
}

static BOOL positionZoom(NSWindow *window, const double *layout, BOOL split, BOOL reveal) {
  WeaveZoomColumn *group = objc_getAssociatedObject(window, &zoomKey);
  if (!layout || !window.inLiveResize || NSApp.currentEvent.type == NSEventTypeLeftMouseDragged) {
    if (reveal && group.split && group.superlayer) revealSplit(group);
    else [group removeFromSuperlayer];
    objc_setAssociatedObject(window, &zoomKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    return NO;
  }
  if (!group) group = beginZoom(window, layout, split);
  if (!group.superlayer || group.split != split) return NO;
  CGSize size = window.contentView.bounds.size;
  CGRect column = group.column;
  CGFloat scale = window.backingScaleFactor;
  if (split) return moveSplit(group, size, round(layout[4] * scale) / scale);
  CGFloat delta = round((size.width - group.initialWidth) * scale / 2) / scale;
  group.frame = (CGRect){CGPointZero, size};
  CGFloat x = column.origin.x + delta, width = column.size.width;
  CGFloat edges[] = {MIN(x, column.origin.x), x, x + width, MAX(x, column.origin.x) + width};
  for (int i = 0; i < 3; ++i) {
    group.sublayers[i].frame = CGRectMake(edges[i], column.origin.y,
                                          edges[i+1] - edges[i], column.size.height);
  }
  return YES;
}

// The handle is supplied only by BrowserWindow.getNativeWindowHandle() in
// the main process. The renderer supplies no pointers, layers or window IDs.
static napi_value position(napi_env env, napi_callback_info info) {
  napi_value args[7], result;
  size_t count = 7, length = 0;
  void *buffer = NULL;
  napi_get_cb_info(env, info, &count, args, NULL, NULL);
  if (!NSThread.isMainThread || (count != 1 && count != 2 && count != 6 && count != 7) ||
      napi_get_buffer_info(env, args[0], &buffer, &length) != napi_ok || length != sizeof(void *)) return NULL;
  NSView *view = (__bridge NSView *)(*(void **)buffer);
  double layout[6];
  bool reveal = false;
  if (count == 2 && napi_get_value_bool(env, args[1], &reveal) != napi_ok) return NULL;
  for (size_t i = 1; count > 2 && i < count; ++i) {
    if (napi_get_value_double(env, args[i], &layout[i-1]) != napi_ok || !isfinite(layout[i-1])) return NULL;
  }
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  BOOL ok = view.window && positionZoom(view.window, count > 2 ? layout : NULL, count == 6, reveal);
  [CATransaction commit];
  napi_get_boolean(env, ok, &result);
  return result;
}

NAPI_MODULE_INIT() {
  napi_value function;
  napi_create_function(env, "position", NAPI_AUTO_LENGTH, position, NULL, &function);
  return function;
}
