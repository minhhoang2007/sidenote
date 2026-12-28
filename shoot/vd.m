#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
@interface CGVirtualDisplayDescriptor : NSObject
@property(retain) dispatch_queue_t queue; @property(retain) NSString *name; @property unsigned maxPixelsWide, maxPixelsHigh, productID, vendorID, serialNum; @property CGSize sizeInMillimeters;
@end
@interface CGVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(unsigned)w height:(unsigned)h refreshRate:(double)r;
@end
@interface CGVirtualDisplaySettings : NSObject
@property unsigned hiDPI; @property(retain) NSArray *modes;
@end
@interface CGVirtualDisplay : NSObject
@property(readonly) unsigned displayID;
- (instancetype)initWithDescriptor:(CGVirtualDisplayDescriptor *)d; - (BOOL)applySettings:(CGVirtualDisplaySettings *)s;
@end
int main(void){@autoreleasepool{CGVirtualDisplayDescriptor*d=[CGVirtualDisplayDescriptor new];d.queue=dispatch_get_main_queue();d.name=@"Shots";d.maxPixelsWide=3840;d.maxPixelsHigh=2400;d.sizeInMillimeters=CGSizeMake(430,270);d.productID=1;d.vendorID=2;d.serialNum=3;
CGVirtualDisplay*v=[[CGVirtualDisplay alloc] initWithDescriptor:d];CGVirtualDisplaySettings*s=[CGVirtualDisplaySettings new];s.hiDPI=1;s.modes=@[[[CGVirtualDisplayMode alloc] initWithWidth:1920 height:1200 refreshRate:60]];BOOL ok=[v applySettings:s];sleep(3);CGRect b=CGDisplayBounds(v.displayID);CGDisplayModeRef m=CGDisplayCopyDisplayMode(v.displayID);
printf("%d %d %d %d %d %zu\n",ok,(int)b.origin.x,(int)b.origin.y,(int)b.size.width,(int)b.size.height,CGDisplayModeGetPixelWidth(m));fflush(stdout);CFRunLoopRun();}}
