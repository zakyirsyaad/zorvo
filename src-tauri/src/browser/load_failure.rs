//! wry's navigation delegate has no callback for a load that failed, so a tab would read as loading
//! for good. This delegate takes the two failure calls and hands every other one to wry's.
use objc2::{
    define_class, msg_send,
    rc::Retained,
    runtime::{AnyObject, NSObject, ProtocolObject, Sel},
    DefinedClass, MainThreadOnly,
};
use objc2_foundation::{ns_string, MainThreadMarker, NSError, NSObjectProtocol, NSURL};
use objc2_web_kit::{WKNavigation, WKNavigationDelegate, WKWebView};
use tauri::AppHandle;
use wry::WebViewExtMacOS;

const MAX_REASON_CHARS: usize = 300;

/// A page that never arrived: its address and WebKit's words for why.
pub struct LoadFailure {
    pub url: String,
    pub reason: String,
}

#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    /// Another load is under way; this one was replaced.
    Superseded,
    /// Nothing loads any more and there is nothing to explain: the user stopped it, or the page
    /// had already arrived and stays.
    Ended,
    Failed,
}

fn outcome(domain: &str, code: isize, is_provisional: bool, is_loading: bool) -> Outcome {
    if is_loading {
        return Outcome::Superseded;
    }
    let is_cancelled = domain == "NSURLErrorDomain" && code == -999;
    // WebKit reports a media file it plays itself as a failed load.
    let is_handled = domain == "WebKitErrorDomain" && code == 204;
    if !is_provisional || is_cancelled || is_handled {
        return Outcome::Ended;
    }
    Outcome::Failed
}

/// One failure call, as WebKit made it.
struct Report {
    domain: String,
    code: isize,
    url: Option<String>,
    reason: String,
    is_provisional: bool,
}

pub struct DelegateData {
    /// wry's own delegate, which the view holds only weakly.
    inner: Retained<ProtocolObject<dyn WKNavigationDelegate>>,
    report: Box<dyn Fn(Report)>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = DelegateData]
    pub struct NavigationDelegate;

    unsafe impl NSObjectProtocol for NavigationDelegate {}

    unsafe impl WKNavigationDelegate for NavigationDelegate {
        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn failed_before_arriving(
            &self,
            _view: &WKWebView,
            _navigation: Option<&WKNavigation>,
            error: &NSError,
        ) {
            self.failed(error, true);
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn failed_after_arriving(
            &self,
            _view: &WKWebView,
            _navigation: Option<&WKNavigation>,
            error: &NSError,
        ) {
            self.failed(error, false);
        }
    }

    impl NavigationDelegate {
        #[unsafe(method(respondsToSelector:))]
        fn responds(&self, selector: Sel) -> bool {
            // SAFETY: both receivers are live objects and the selector takes one selector.
            unsafe {
                let own: bool = msg_send![super(self), respondsToSelector: selector];
                own || msg_send![&*self.ivars().inner, respondsToSelector: selector]
            }
        }

        #[unsafe(method(forwardingTargetForSelector:))]
        fn forwarding_target(&self, _selector: Sel) -> *mut AnyObject {
            let inner: &AnyObject = (*self.ivars().inner).as_ref();
            std::ptr::from_ref(inner).cast_mut()
        }
    }
);

impl NavigationDelegate {
    /// Puts itself in front of the delegate wry gave `view`. The view keeps delegates weakly, so
    /// the caller holds the result for as long as the view.
    pub fn install(
        mtm: MainThreadMarker,
        view: &WKWebView,
        app: AppHandle,
        session: String,
        tab: String,
    ) -> Result<Retained<Self>, String> {
        // SAFETY: a retained view on its main thread.
        let inner = unsafe { view.navigationDelegate() }
            .ok_or("The browser view has no navigation delegate.")?;
        let object = Self::wrap(
            mtm,
            inner,
            Box::new(move |report| settle(&app, &session, &tab, report)),
        );
        // SAFETY: a public setter with a live delegate.
        unsafe { view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*object))) };
        Ok(object)
    }

    fn wrap(
        mtm: MainThreadMarker,
        inner: Retained<ProtocolObject<dyn WKNavigationDelegate>>,
        report: Box<dyn Fn(Report)>,
    ) -> Retained<Self> {
        let object = mtm
            .alloc::<Self>()
            .set_ivars(DelegateData { inner, report });
        // SAFETY: NSObject's initializer.
        unsafe { msg_send![super(object), init] }
    }

    fn failed(&self, error: &NSError, is_provisional: bool) {
        let url = error
            .userInfo()
            .objectForKey(ns_string!("NSErrorFailingURLKey"))
            .and_then(|url| url.downcast::<NSURL>().ok())
            .and_then(|url| url.absoluteString())
            .map(|url| url.to_string())
            .filter(|url| super::navigation_url(url).is_ok());
        let reason = error
            .localizedDescription()
            .to_string()
            .chars()
            .filter(|character| !character.is_control())
            .take(MAX_REASON_CHARS)
            .collect();
        (self.ivars().report)(Report {
            domain: error.domain().to_string(),
            code: error.code(),
            url,
            reason,
            is_provisional,
        });
    }
}

/// WebKit can report from inside `stopLoading` or `loadRequest`, while the caller still borrows
/// the sessions, so the tab is changed on a later turn of the main thread.
fn settle(app: &AppHandle, session: &str, tab: &str, report: Report) {
    let (app, session, tab_id) = (app.clone(), session.to_string(), tab.to_string());
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            super::with_tab(&session, &tab_id, |tab| {
                // A link that failed in a page that is there leaves that page as it is.
                if !tab.loading {
                    return;
                }
                // SAFETY: a public property of the retained view, read on its main thread.
                let is_loading = unsafe { tab.view.webview().isLoading() };
                match outcome(
                    &report.domain,
                    report.code,
                    report.is_provisional,
                    is_loading,
                ) {
                    Outcome::Superseded => {}
                    Outcome::Ended => tab.loading = false,
                    Outcome::Failed => {
                        tab.loading = false;
                        tab.failure = Some(LoadFailure {
                            url: report.url.unwrap_or_else(|| tab.initial_url.clone()),
                            reason: report.reason,
                        });
                    }
                }
            });
            super::changed(&handle, &session);
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2::sel;
    use objc2_foundation::{NSDictionary, NSString};
    use std::cell::Cell;
    use std::{cell::RefCell, rc::Rc};

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[ivars = Cell<bool>]
        struct FakeWry;
        unsafe impl NSObjectProtocol for FakeWry {}
        unsafe impl WKNavigationDelegate for FakeWry {
            #[unsafe(method(webView:didFinishNavigation:))]
            fn finished(&self, _view: Option<&WKWebView>, _navigation: Option<&WKNavigation>) {
                self.ivars().set(true);
            }
        }
    );

    #[test]
    fn wrys_own_callbacks_still_reach_it_and_a_failure_is_reported() {
        // SAFETY: plain NSObjects used on this thread alone; no view or other AppKit object.
        let mtm = unsafe { MainThreadMarker::new_unchecked() };
        let fake = mtm.alloc::<FakeWry>().set_ivars(Cell::new(false));
        let fake: Retained<FakeWry> = unsafe { msg_send![super(fake), init] };
        let reports = Rc::new(RefCell::new(Vec::new()));
        let seen = Rc::clone(&reports);
        let delegate = NavigationDelegate::wrap(
            mtm,
            ProtocolObject::from_retained(fake.clone()),
            Box::new(move |report| seen.borrow_mut().push(report)),
        );
        let responds = |selector: Sel| -> bool {
            unsafe { msg_send![&*delegate, respondsToSelector: selector] }
        };
        assert!(responds(sel!(webView:didFinishNavigation:)));
        assert!(responds(
            sel!(webView:didFailProvisionalNavigation:withError:)
        ));
        assert!(!responds(sel!(webView:didCommitNavigation:)));

        let none: *mut AnyObject = std::ptr::null_mut();
        // Through the superclass type, as WebKit sends it: the class itself has no such method.
        let object: &AnyObject = (*delegate).as_ref();
        let target: *mut AnyObject = unsafe {
            msg_send![object, forwardingTargetForSelector: sel!(webView:didFinishNavigation:)]
        };
        let _: () = unsafe { msg_send![&*target, webView: none, didFinishNavigation: none] };
        assert!(fake.ivars().get());

        let address = NSURL::URLWithString(&NSString::from_str("http://localhost:3000/")).unwrap();
        let info = NSDictionary::from_retained_objects(
            &[ns_string!("NSErrorFailingURLKey")],
            &[Retained::into_super(Retained::into_super(address))],
        );
        let error = unsafe {
            NSError::errorWithDomain_code_userInfo(
                ns_string!("NSURLErrorDomain"),
                -1004,
                Some(&info),
            )
        };
        delegate.failed(&error, true);
        let reports = reports.borrow();
        assert_eq!(reports.len(), 1);
        assert_eq!(reports[0].url.as_deref(), Some("http://localhost:3000/"));
        assert_eq!((reports[0].code, reports[0].is_provisional), (-1004, true));
        assert!(!reports[0].reason.is_empty());
    }

    #[test]
    fn a_load_that_never_arrived_fails_and_a_stopped_or_replaced_one_does_not() {
        let refused = ("NSURLErrorDomain", -1004);
        assert_eq!(outcome(refused.0, refused.1, true, false), Outcome::Failed);
        assert_eq!(
            outcome(refused.0, refused.1, true, true),
            Outcome::Superseded
        );
        // The page is on screen; only the rest of it did not come.
        assert_eq!(outcome(refused.0, refused.1, false, false), Outcome::Ended);
        assert_eq!(
            outcome("NSURLErrorDomain", -999, true, false),
            Outcome::Ended
        );
        assert_eq!(
            outcome("WebKitErrorDomain", 204, true, false),
            Outcome::Ended
        );
        // A download or an address Zorvo refuses leaves an empty tab, so it says why.
        assert_eq!(
            outcome("WebKitErrorDomain", 102, true, false),
            Outcome::Failed
        );
    }

    #[test]
    fn reload_asks_for_the_address_again_when_no_page_arrived() {
        let (dead, page) = ("http://localhost:3000/", "https://example.com/");
        assert_eq!(
            super::super::reload_address(Some(dead), true, page),
            Some(dead)
        );
        assert_eq!(super::super::reload_address(None, false, dead), Some(dead));
        assert_eq!(super::super::reload_address(None, true, page), None);
        assert_eq!(
            super::super::reload_address(None, false, "about:blank"),
            None
        );
    }
}
