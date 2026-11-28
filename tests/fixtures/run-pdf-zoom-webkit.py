"""Mapped native WebKitGTK runner; holds keys through XTEST/server autorepeat."""
import json, sys, subprocess, time
import gi
gi.require_version('Gtk','3.0')
gi.require_version('WebKit2','4.1')
from gi.repository import Gtk, WebKit2, GLib
result={'passed':False,'error':'native zoom deadline'}
window=Gtk.Window()
window.set_default_size(1000,700)
manager=WebKit2.UserContentManager()
manager.register_script_message_handler('test')
view=WebKit2.WebView(user_content_manager=manager)
window.add(view)
def receive(_manager,message):
 global result
 payload=json.loads(message.get_js_value().to_string())
 if 'hold' in payload:
  key=payload['hold'];duration=payload.get('ms',900)
  view.grab_focus()
  subprocess.run(['xdotool','windowfocus','--sync',str(window.get_window().get_xid())],check=True)
  subprocess.run(['xdotool','keydown',key],check=True)
  def release():
   start=time.time()*1000
   subprocess.run(['xdotool','keyup',key],check=True)
   end=time.time()*1000
   view.evaluate_javascript(f'window.__zoomTrace.push({{kind:"physical-release",time:{end}-performance.timeOrigin,start:{start}-performance.timeOrigin}});window.__holdDone=true' ,-1,None,None,None,None,None)
   return GLib.SOURCE_REMOVE
  if payload.get('focusAfter'):
   def focus_control():
    view.evaluate_javascript("document.querySelector('.status-commands').focus();window.__zoomTrace.push({kind:'focus-cutoff',time:performance.now()})",-1,None,None,None,None,None)
    return GLib.SOURCE_REMOVE
   GLib.timeout_add(payload['focusAfter'],focus_control)
  if payload.get('overlayAfter'):
   def open_overlay():
    subprocess.Popen(['xdotool','key','colon'])
    view.evaluate_javascript("const timer=setInterval(()=>{if(document.querySelector('.command-palette')){clearInterval(timer);window.__zoomTrace.push({kind:'overlay-cutoff',time:performance.now()})}},10)",-1,None,None,None,None,None)
    return GLib.SOURCE_REMOVE
   GLib.timeout_add(payload['overlayAfter'],open_overlay)
  GLib.timeout_add(duration,release)
 elif 'rapid' in payload:
  view.grab_focus()
  subprocess.run(['xdotool','windowfocus','--sync',str(window.get_window().get_xid())],check=True)
  process=subprocess.Popen(['xdotool','key','--delay','40',*payload['rapid']])
  def check_rapid():
   if process.poll() is None:return GLib.SOURCE_CONTINUE
   view.evaluate_javascript('window.__rapidDone=true',-1,None,None,None,None,None)
   return GLib.SOURCE_REMOVE
  GLib.timeout_add(10,check_rapid)
 elif 'resize' in payload:
  window.resize(*payload['resize'])
 else:
  result=payload;Gtk.main_quit()
manager.connect('script-message-received::test',receive)
window.show_all()
view.load_uri(sys.argv[1])
GLib.timeout_add_seconds(100,lambda: (Gtk.main_quit(),GLib.SOURCE_REMOVE)[1])
Gtk.main()
window.destroy()
print(json.dumps(result),flush=True)
sys.exit(0 if result.get('passed') else 1)
