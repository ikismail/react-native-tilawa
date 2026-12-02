// Force-included into the onnxruntime-react-native pod by react-native-tilawa's config plugin.
// onnxruntime-react-native 1.24.3 casts the bridge to RCTCxxBridge, which React Native 0.88 no longer declares.
// The bridgeless RCTBridgeProxy it receives at runtime still answers `runtime`, so declaring the class is enough.
// Source: Tilawa docs/support.md, "Building onnxruntime-react-native 1.24.3", fix 2.
#ifdef __OBJC__
#import <React/RCTBridge.h>
@interface RCTCxxBridge : RCTBridge
@property (nonatomic, readonly) void *runtime;
@end
#endif
