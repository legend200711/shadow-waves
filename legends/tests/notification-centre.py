"""
notification-centre.py — a stand-in for the desktop's notification centre, for push-browser.cjs.

Chromium on Linux hands every notification to whoever owns org.freedesktop.Notifications on the
session's message bus. This program does, on a bus that only the test uses. It prints what it is asked to
show or take away as one JSON line each, and reads what a person does from its input:
    tap <id>       the person taps the notification
    dismiss <id>   the person swipes it away
Needs python3 with dbus and gi (Debian and Ubuntu: python3-dbus, python3-gi).
"""
import json
import sys

import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

NAME, PATH = 'org.freedesktop.Notifications', '/org/freedesktop/Notifications'


def say(**event):
    print(json.dumps(event), flush=True)


class Centre(dbus.service.Object):
    last = 0

    @dbus.service.method(NAME, in_signature='susssasa{sv}i', out_signature='u')
    def Notify(self, app, replaces, icon, title, body, actions, hints, timeout):
        if not replaces:
            Centre.last += 1
        number = int(replaces or Centre.last)
        say(event='shown', id=number, title=str(title), body=str(body))
        return dbus.UInt32(number)

    @dbus.service.method(NAME, in_signature='', out_signature='as')
    def GetCapabilities(self):
        return ['actions', 'body', 'icon-static', 'persistence']

    @dbus.service.method(NAME, in_signature='', out_signature='ssss')
    def GetServerInformation(self):
        return 'stand-in', 'LEGENDS tests', '1.0', '1.2'

    @dbus.service.method(NAME, in_signature='u', out_signature='')
    def CloseNotification(self, number):
        say(event='closed', id=int(number))
        self.NotificationClosed(number, 3)

    @dbus.service.signal(NAME, signature='uu')
    def NotificationClosed(self, number, reason):
        pass

    @dbus.service.signal(NAME, signature='us')
    def ActionInvoked(self, number, action):
        pass


def person(_source, _condition):
    line = sys.stdin.readline()
    if not line:
        loop.quit()
        return False
    what, number = line.split()
    if what == 'tap':
        centre.ActionInvoked(dbus.UInt32(int(number)), 'default')
    else:
        centre.NotificationClosed(dbus.UInt32(int(number)), 2)
    return True


DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
owner = dbus.service.BusName(NAME, bus)
centre = Centre(bus, PATH)
GLib.io_add_watch(sys.stdin.fileno(), GLib.IO_IN | GLib.IO_HUP, person)
loop = GLib.MainLoop()
say(event='ready')
loop.run()
