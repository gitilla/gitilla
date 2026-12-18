#import <UserNotifications/UserNotifications.h>

API_AVAILABLE(macos(11.0))
@interface GitillaNotificationDelegate : NSObject <UNUserNotificationCenterDelegate>
@end

@implementation GitillaNotificationDelegate
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))complete {
    complete(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList |
             UNNotificationPresentationOptionSound);
}
@end

// Called on a blocking worker. A null title only requests permission.
API_AVAILABLE(macos(11.0))
static int notify_app(const char *title, const char *body) {
    @autoreleasepool {
        // Standalone development binaries have no app identity for UserNotifications.
        if (!NSBundle.mainBundle.bundleIdentifier) return 1;

        UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
        static GitillaNotificationDelegate *delegate;
        static dispatch_once_t once;
        dispatch_once(&once, ^{
            delegate = [GitillaNotificationDelegate new];
            center.delegate = delegate;
        });

        UNMutableNotificationContent *content = nil;
        if (title) {
            content = [UNMutableNotificationContent new];
            content.title = [NSString stringWithUTF8String:title];
            content.body = [NSString stringWithUTF8String:body];
            content.sound = UNNotificationSound.defaultSound;
        }

        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block int result = 0;
        [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound
                              completionHandler:^(BOOL granted, NSError *error) {
            if (!granted || error || !content) {
                result = error ? 3 : (granted ? 0 : 2);
                dispatch_semaphore_signal(done);
                return;
            }
            UNNotificationRequest *request =
                [UNNotificationRequest requestWithIdentifier:NSUUID.UUID.UUIDString
                                                    content:content trigger:nil];
            [center addNotificationRequest:request withCompletionHandler:^(NSError *failure) {
                result = failure ? 3 : 0;
                dispatch_semaphore_signal(done);
            }];
        }];
        if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 120 * NSEC_PER_SEC))) {
            return 3;
        }
        return result;
    }
}

int gitilla_notify(const char *title, const char *body) {
    // Rust links with -nodefaultlibs, so @available's compiler runtime helper is unavailable.
    @autoreleasepool {
        if (NSProcessInfo.processInfo.operatingSystemVersion.majorVersion < 11) return 1;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunguarded-availability-new"
        return notify_app(title, body);
#pragma clang diagnostic pop
    }
}
