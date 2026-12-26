use super::*;
use std::io::ErrorKind;
use zbus::blocking::{connection::Builder, Connection};

/// A connection to the session bus, opened by the first call and again after it broke.
pub struct Link {
    timeout: Duration,
    open: Mutex<Option<Connection>>,
}

impl Link {
    pub const fn new(timeout: Duration) -> Link {
        Link {
            timeout,
            open: Mutex::new(None),
        }
    }

    #[cfg(test)]
    pub fn over(connection: Connection) -> Link {
        Link {
            open: Mutex::new(Some(connection)),
            ..Link::new(CALL)
        }
    }

    pub fn connection(&self) -> Result<Connection, HostError> {
        let mut open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(connection) = &*open {
            return Ok(connection.clone());
        }
        let connection = Builder::session()
            .and_then(|b| b.method_timeout(self.timeout).build())
            .map_err(|e| HostError::Unavailable(e.to_string()))?;
        Ok(open.insert(connection).clone())
    }

    /// Calls a method of the extension.
    pub fn call<B, R>(&self, method: &str, body: &B) -> Result<R, HostError>
    where
        B: serde::Serialize + DynamicType,
        R: DeserializeOwned + Type,
    {
        self.call_on(INTERFACE, method, body)
    }

    pub fn version(&self) -> Result<u32, HostError> {
        let property = (INTERFACE, "Version");
        let value: zbus::zvariant::OwnedValue =
            self.call_on("org.freedesktop.DBus.Properties", "Get", &property)?;
        u32::try_from(value).map_err(|e| HostError::Failed(e.to_string()))
    }

    fn call_on<B, R>(&self, interface: &str, method: &str, body: &B) -> Result<R, HostError>
    where
        B: serde::Serialize + DynamicType,
        R: DeserializeOwned + Type,
    {
        let connection = self.connection()?;
        let answer =
            connection.call_method(Some(BUS_NAME), OBJECT_PATH, Some(interface), method, body);
        let result = answer.and_then(|message| message.body().deserialize::<R>());
        result.map_err(|e| {
            if is_broken(&e) {
                self.open.lock().unwrap_or_else(|e| e.into_inner()).take();
            }
            host_error(e)
        })
    }
}

/// The connection itself is of no use any more.
fn is_broken(error: &zbus::Error) -> bool {
    matches!(error, zbus::Error::InputOutput(e) if e.kind() != ErrorKind::TimedOut)
}

pub fn host_error(error: zbus::Error) -> HostError {
    match &error {
        zbus::Error::InputOutput(e) if e.kind() == ErrorKind::TimedOut => HostError::NotAnswering,
        zbus::Error::InputOutput(_) => HostError::Unavailable(error.to_string()),
        zbus::Error::MethodError(name, text, _) => {
            let text = text.clone().unwrap_or_else(|| name.to_string());
            let name = name.as_str();
            if name.strip_prefix(INTERFACE) == Some(".Error.Gone") {
                return HostError::Gone;
            }
            match name.strip_prefix("org.freedesktop.DBus.Error.") {
                // NoReply: the shell went away while it had the call. Unknown object: the extension
                // is being disabled.
                Some("ServiceUnknown" | "NameHasNoOwner" | "NoReply" | "Disconnected")
                | Some("UnknownObject" | "UnknownInterface" | "UnknownMethod") => {
                    HostError::Unavailable(text)
                }
                Some("Timeout" | "TimedOut") => HostError::NotAnswering,
                _ => HostError::Failed(text),
            }
        }
        _ => HostError::Failed(error.to_string()),
    }
}
