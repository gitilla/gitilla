#import <AppKit/AppKit.h>
#import <UserNotifications/UserNotifications.h>
#import <stdatomic.h>

typedef void (*gitilla_notification_click_cb)(const char *payload);

static _Atomic(gitilla_notification_click_cb) g_click_callback = NULL;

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

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
didReceiveNotificationResponse:(UNNotificationResponse *)response
         withCompletionHandler:(void (^)(void))complete {
    if (![response.actionIdentifier isEqualToString:UNNotificationDismissActionIdentifier]) {
        dispatch_async(dispatch_get_main_queue(), ^{
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
            [NSApp activateIgnoringOtherApps:YES];
#pragma clang diagnostic pop
        });
        gitilla_notification_click_cb callback = atomic_load(&g_click_callback);
        if (callback) {
            id raw = response.notification.request.content.userInfo[@"payload"];
            const char *utf8 = [raw isKindOfClass:[NSString class]] ? [(NSString *)raw UTF8String] : "";
            callback(utf8 ? utf8 : "");
        }
    }
    complete();
}
@end

API_AVAILABLE(macos(11.0))
static UNUserNotificationCenter *ensure_center(void) {
    // Standalone development binaries have no app identity for UserNotifications.
    if (!NSBundle.mainBundle.bundleIdentifier) return nil;

    UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
    static GitillaNotificationDelegate *delegate;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        delegate = [GitillaNotificationDelegate new];
        center.delegate = delegate;
    });
    return center;
}

// Called on a blocking worker. A null title only requests permission.
API_AVAILABLE(macos(11.0))
static int notify_app(const char *title, const char *body, const char *payload) {
    @autoreleasepool {
        UNUserNotificationCenter *center = ensure_center();
        if (!center) return 1;

        UNMutableNotificationContent *content = nil;
        if (title) {
            content = [UNMutableNotificationContent new];
            content.title = [NSString stringWithUTF8String:title] ?: @"";
            content.body = [NSString stringWithUTF8String:body] ?: @"";
            content.sound = UNNotificationSound.defaultSound;
            if (payload && payload[0] != '\0') {
                NSString *payloadStr = [NSString stringWithUTF8String:payload];
                if (payloadStr) {
                    content.userInfo = @{ @"payload": payloadStr };
                }
            }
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

void gitilla_notifications_init(gitilla_notification_click_cb callback) {
    atomic_store(&g_click_callback, callback);
    @autoreleasepool {
        if (NSProcessInfo.processInfo.operatingSystemVersion.majorVersion < 11) return;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunguarded-availability-new"
        (void)ensure_center();
#pragma clang diagnostic pop
    }
}

int gitilla_notify(const char *title, const char *body, const char *payload) {
    // Rust links with -nodefaultlibs, so @available's compiler runtime helper is unavailable.
    @autoreleasepool {
        if (NSProcessInfo.processInfo.operatingSystemVersion.majorVersion < 11) return 1;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunguarded-availability-new"
        return notify_app(title, body, payload);
#pragma clang diagnostic pop
    }
}
