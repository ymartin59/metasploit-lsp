# frozen_string_literal: true
# Type-seeding shim for Metasploit resource-script <ruby> blocks.
# This file is prepended to the virtual Ruby document handed to Solargraph so
# that the msfconsole driver DSL resolves to real types. It is never executed;
# its lines are excluded from source position mapping.

# @return [Msf::Framework] the running framework instance
def framework; end

# Execute a single msfconsole command line.
# @param cmd [String]
# @return [void]
def run_single(cmd); end

# @param msg [String] @return [void]
def print_status(msg); end
# @param msg [String] @return [void]
def print_line(msg); end
# @param msg [String] @return [void]
def print_error(msg); end
# @param msg [String] @return [void]
def print_good(msg); end
# @param msg [String] @return [void]
def print_warning(msg); end
# @param msg [String] @return [void]
def print_debug(msg); end

# @return [Msf::Module, nil] the currently selected module, if any
def active_module; end
