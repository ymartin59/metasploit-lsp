# frozen_string_literal: true
#
# A Solargraph diagnostics reporter backed by Prism, offered as a lighter, lint-free
# alternative to the RuboCop reporter for Metasploit resource scripts.
#
# It reports Ruby *syntax errors* and Prism's *warnings* (e.g. "assigned but unused
# variable") with precise ranges and clear messages, without RuboCop's style opinions
# or its startup/analysis cost. It self-registers under the name "prism" so it can be
# selected via `reporters: [prism]` in a generated .solargraph.yml, and is loaded via
# the workspace `plugins:` list.
#
# Loaded inside the Solargraph process; never part of the Node host.

require 'prism'

module Solargraph
  module Diagnostics
    class PrismReporter < Base
      # LSP DiagnosticSeverity
      SEVERITY_ERROR = 1
      SEVERITY_WARNING = 2

      # @param source [Solargraph::Source]
      # @param _api_map [Solargraph::ApiMap]
      # @return [Array<Hash>]
      def diagnose(source, _api_map)
        result = ::Prism.parse(source.code)
        diagnostics = []
        result.errors.each { |err| diagnostics << build(err, SEVERITY_ERROR) }
        result.warnings.each { |warn| diagnostics << build(warn, SEVERITY_WARNING) }
        diagnostics
      rescue StandardError => e
        # Never let a reporter crash the diagnose loop.
        [{
          range: zero_range,
          severity: SEVERITY_WARNING,
          source: 'Prism',
          message: "Prism reporter error: #{e.class}: #{e.message}"
        }]
      end

      private

      # @param item [Prism::ParseError, Prism::ParseWarning]
      # @param severity [Integer]
      # @return [Hash]
      def build(item, severity)
        loc = item.location
        {
          range: {
            start: { line: loc.start_line - 1, character: loc.start_column },
            end: { line: loc.end_line - 1, character: loc.end_column }
          },
          severity: severity,
          source: 'Prism',
          message: item.message
        }
      end

      # @return [Hash]
      def zero_range
        { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }
      end
    end
  end
end

Solargraph::Diagnostics.register 'prism', Solargraph::Diagnostics::PrismReporter
