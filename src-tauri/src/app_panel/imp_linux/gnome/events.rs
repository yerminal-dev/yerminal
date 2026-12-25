use super::*;
use zbus::blocking::{fdo::DBusProxy, Connection, MessageIterator};
use zbus::message::Type as Kind;
use zbus::{MatchRule, Message};

/// Starts the thread that hands the extension's signals on until the extension goes away.
pub fn forward(connection: &Connection, events: Sender<HostEvent>) -> Result<(), HostError> {
    let failed = |e: zbus::Error| link::host_error(e);
    let bus = DBusProxy::new(connection).map_err(failed)?;
    // The extension sends its signals to this connection alone, only this one needs a rule.
    let leaving = MatchRule::builder()
        .msg_type(Kind::Signal)
        .sender("org.freedesktop.DBus")
        .and_then(|rule| rule.member("NameOwnerChanged"))
        .and_then(|rule| rule.arg(0, BUS_NAME))
        .map_err(failed)?
        .build();
    bus.add_match_rule(leaving).map_err(|e| failed(e.into()))?;
    let messages = MessageIterator::from(connection);
    // It may have gone before the rule was set.
    let name = BUS_NAME
        .try_into()
        .map_err(|e: zbus::names::Error| failed(e.into()))?;
    if !bus.name_has_owner(name).map_err(|e| failed(e.into()))? {
        return Err(HostError::Unavailable("the extension is gone".to_owned()));
    }
    std::thread::spawn(move || {
        for message in messages {
            let Ok(message) = message else { break };
            match event(&message) {
                Some(HostEvent::Lost) => break,
                Some(event) if events.send(event).is_err() => return,
                _ => {}
            }
        }
        let _ = events.send(HostEvent::Lost);
    });
    Ok(())
}

pub fn event(message: &Message) -> Option<HostEvent> {
    let header = message.header();
    if header.message_type() != Kind::Signal {
        return None;
    }
    let (interface, member) = (header.interface()?.as_str(), header.member()?.as_str());
    if interface == INTERFACE {
        let id = WindowId::try_from(message.body().deserialize::<u64>().ok()?).ok()?;
        return match member {
            "Changed" => Some(HostEvent::Changed(id)),
            "Gone" => Some(HostEvent::Gone(id)),
            _ => None,
        };
    }
    let from_bus = header.sender()?.as_str() == "org.freedesktop.DBus";
    if !from_bus || member != "NameOwnerChanged" {
        return None;
    }
    let body = message.body();
    let (name, old, _new): (String, String, String) = body.deserialize().ok()?;
    (name == BUS_NAME && !old.is_empty()).then_some(HostEvent::Lost)
}
