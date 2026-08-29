#!/usr/bin/env ruby
# frozen_string_literal: true
#
# Regenerate data/msf-knowledge.json from an installed metasploit-framework.
# Extracts console command verbs from the dispatcher sources and a set of common
# datastore options. Run with the framework's Ruby, e.g.:
#
#   /opt/metasploit-framework/bin/msfconsole ... # not needed; this only reads sources
#   ruby scripts/generate-knowledge.rb [FRAMEWORK_ROOT]
#
# FRAMEWORK_ROOT defaults to /opt/metasploit-framework/embedded/framework.

require 'json'

root = ARGV[0] || '/opt/metasploit-framework/embedded/framework'
dispatch_dir = File.join(root, 'lib', 'msf', 'ui', 'console', 'command_dispatcher')

abort("dispatcher dir not found: #{dispatch_dir}") unless File.directory?(dispatch_dir)

commands = {}
Dir.glob(File.join(dispatch_dir, '**', '*.rb')).each do |file|
  dispatcher = File.basename(file, '.rb')
  src = File.read(file)
  # Command tables map "verb" => "description".
  src.scan(/"([a-z_][a-z0-9_]*)"\s*=>\s*"([^"]*)"/).each do |name, help|
    next if commands.key?(name)

    commands[name] = {
      'name' => name,
      'dispatcher' => dispatcher,
      'help' => help,
      'usage' => name,
      'takesModule' => %w[use search].include?(name),
      'takesOption' => %w[set setg unset unsetg get getg].include?(name)
    }
  end
end

options = %w[
  RHOSTS RHOST RPORT LHOST LPORT SRVHOST SRVPORT PAYLOAD TARGET SESSION THREADS
  VERBOSE PORTS USERNAME PASSWORD USER_FILE PASS_FILE SSL Proxies
].map { |o| { 'name' => o, 'help' => "Datastore option #{o}" } }

out = {
  'generatedFrom' => "framework:#{root}",
  'commands' => commands.values.sort_by { |c| c['name'] },
  'options' => options
}

dest = File.expand_path('../data/msf-knowledge.json', __dir__)
File.write(dest, JSON.pretty_generate(out))
warn "wrote #{commands.size} commands to #{dest}"
